"""Extending a stay sold at an agreed nightly rate (RES-2026-00259: the desk
was refused with "typed by hand cannot be combined with an agreed rate")."""

from __future__ import annotations

import frappe

from kamra import api
from kamra import folio as folio_mod
from kamra.tests.audit_fixtures import (
	PROP_A, TODAY, AuditTestCase, d, make_property, make_reservation, make_room, make_room_type)


class ExtendAgreedPriceTestCase(AuditTestCase):
	properties = (PROP_A,)

	def setUp(self):
		super().setUp()
		self.at(TODAY, "kamra.folio", "kamra.business_date", "kamra.ledger")
		make_property(PROP_A, business_date=TODAY)
		# prices shown with tax and levy inside, like the live houses
		frappe.db.set_value("Property", PROP_A, {
			"rates_include_tax": 1, "rates_include_levy": 1, "room_levy_percent": 2})
		frappe.clear_document_cache("Property", PROP_A)
		self.rt = make_room_type(PROP_A, "STD", base_price=5000)
		self.room = make_room(PROP_A, self.rt, "101")
		frappe.db.delete("Long Stay Discount", {"property": PROP_A})

	def stay(self, rate=3411, status="Checked In", **kw):
		return make_reservation(PROP_A, self.rt, d(-1), d(0), status=status, room=self.room,
		                        auto_price=1, agreed_rate=rate, **kw)

	def go(self, res, out, price=None):
		p = api.extend_stay_preview(res.name, out, night_price=price)
		r = api.extend_stay(res.name, out, confirm_price=1, request_payment=0, night_price=price)
		self.assertAlmostEqual(p["new_amount"], r["amount_after_tax"], delta=0.05)
		return p, r, frappe.get_doc("Reservation", res.name)

	def test_another_price_for_the_extra_nights(self):
		res = self.stay()
		self.assertAlmostEqual(float(res.amount_after_tax), 3411, delta=0.05)
		folio_mod.post_room_night(res, d(-1))
		p, r, doc = self.go(res, d(2), 3000)
		self.assertAlmostEqual(r["amount_after_tax"], 3411 + 2 * 3000, delta=0.05)
		self.assertEqual((p["night_price"], p["agreed_price"]), (3000, 3411))
		self.assertEqual(float(doc.agreed_rate or 0), 0)
		# again, with the box left as it is: the last price
		_, r2, doc = self.go(doc, d(3))
		self.assertAlmostEqual(r2["amount_after_tax"], 3411 + 3 * 3000, delta=0.05)
		# the folio bills what the booking says
		folio_mod.post_remaining_nights(doc)
		billed = sum(frappe.get_all("Folio", filters={"reservation": doc.name}, pluck="grand_total"))
		self.assertAlmostEqual(float(doc.amount_after_tax), billed, delta=0.05)

	def test_a_higher_price_on_a_confirmed_booking(self):
		_, r, _ = self.go(self.stay(status="Confirmed"), d(1), 4500.5)
		self.assertAlmostEqual(r["amount_after_tax"], 3411 + 4500.5, delta=0.05)

	def _agreed(self, price):
		p, r, doc = self.go(self.stay(rate=5714.28), d(1), price)
		self.assertEqual(p["suggested_price"], 5714.28)
		self.assertAlmostEqual(r["amount_after_tax"], 2 * 5714.28, delta=0.05)
		self.assertAlmostEqual(float(doc.agreed_rate), 5714.28)

	def test_the_box_left_empty_keeps_the_agreed_price(self):
		self._agreed(None)

	def test_the_box_left_as_filled_keeps_the_agreed_price(self):
		self._agreed(5714.28)
