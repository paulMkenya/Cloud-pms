"""Extending a stay works however the stay was priced. RES-2026-00259: the
desk was refused with "typed by hand cannot be combined with an agreed
rate". The rules: the nights already in the stay keep what the guest agreed,
the extra nights cost what the desk typed, a box left alone never gives a
free night, and the folio bills what the booking says."""

from __future__ import annotations

import frappe

from kamra import api
from kamra import folio as folio_mod
from kamra.tests.audit_fixtures import (
	PROP_A, TODAY, AuditTestCase, d, make_property, make_reservation, make_room, make_room_type)

HOUSES = {
	"tax and levy inside": {"rates_include_tax": 1, "rates_include_levy": 1, "room_levy_percent": 2},
	"tax on top": {"rates_include_tax": 0, "rates_include_levy": 0, "room_levy_percent": 0},
	"cleaning fee": {"rates_include_tax": 1, "rates_include_levy": 1, "room_levy_percent": 2,
	                 "cleaning_fee": 500, "cleaning_fee_taxable": 0},
}


class ExtendStayTestCase(AuditTestCase):
	properties = (PROP_A,)

	def setUp(self):
		super().setUp()
		self.at(TODAY, "kamra.folio", "kamra.business_date", "kamra.ledger")
		make_property(PROP_A, business_date=TODAY)
		self.house("tax and levy inside")
		self.rt = make_room_type(PROP_A, "STD", base_price=5000)
		self.room = make_room(PROP_A, self.rt, "101")
		for dt in ("Long Stay Discount", "Rate Guardrail"):
			frappe.db.delete(dt, {"property": PROP_A})

	def house(self, name):
		frappe.db.set_value("Property", PROP_A, {"cleaning_fee": 0, **HOUSES[name]})
		frappe.clear_document_cache("Property", PROP_A)

	def doc(self, dt, **kw):
		return frappe.get_doc({"doctype": dt, "property": PROP_A, **kw}).insert(ignore_permissions=True).name

	def stay(self, kind="agreed", status="Checked In", nights=2, **kw):
		"""A stay of `nights` ending today, priced one of the ways there are."""
		f = {"auto_price": 1}
		if kind == "agreed":
			f["agreed_rate"] = 3411
		elif kind == "odd agreed":
			f["agreed_rate"] = 5714.28
		elif kind == "rate plan":
			f["rate_plan"] = self.doc("Rate Plan", rate_plan_name="Ten off", code="TEN" + frappe.generate_hash(length=5),
			                          modifier_type="Percent", modifier_value=-10)
		elif kind == "voucher":
			f["voucher"] = self.doc("Discount Voucher", voucher_code="V" + frappe.generate_hash(length=6).upper(),
			                        discount_type="Percent", value=10)
		elif kind == "long stay":
			self.doc("Long Stay Discount", min_nights=2, discount_percent=20)
		elif kind == "typed":
			f = {"auto_price": 0, "night_rates": [{"stay_date": d(i - nights), "hand_price": 2500 + i} for i in range(nights)]}
		elif kind in ("total", "bare total"):
			f = {}
		res = make_reservation(PROP_A, self.rt, d(-nights), d(0), status="Confirmed", room=self.room, **f)
		if kind in ("total", "bare total"):
			# an Airbnb payout: one amount for the whole stay
			res.auto_price = 0
			gst = float(res.night_rates[0].gst_rate) if res.get("night_rates") else 0
			if kind == "total":
				from kamra.pricing import room_net_rate
				rt = frappe.get_doc("Room Type", self.rt)
				net, gst = room_net_rate(PROP_A, rt, 4000)
				res.set("night_rates", [{"stay_date": d(i - nights), "rate": float(net), "gst_rate": float(gst)}
				                        for i in range(nights)])
			else:
				res.set("night_rates", [])
			res.amount_after_tax = 4000 * nights
			res.amount_before_tax = res.amount_after_tax
			res.tax_amount = 0
			res.save()
		if status == "Checked In":
			res.status = "Checked In"
			res.save()
		return frappe.get_doc("Reservation", res.name)

	def go(self, res, out, price=None):
		p = api.extend_stay_preview(res.name, out, night_price=price)
		r = api.extend_stay(res.name, out, confirm_price=1, request_payment=0, night_price=price)
		doc = frappe.get_doc("Reservation", res.name)
		self.assertAlmostEqual(p["new_amount"], r["amount_after_tax"], delta=0.05)
		if r["amount_after_tax"]:
			self.assertEqual(len(doc.night_rates), doc.nights)
		return p, r, doc

	def close(self, a, b):
		self.assertAlmostEqual(float(a), float(b), delta=0.06)

	def shown(self, price, nights):
		"""What `nights` at a typed price add to the bill."""
		from kamra.pricing import room_net_rate
		if frappe.db.get_value("Property", PROP_A, "rates_include_tax"):
			return price * nights
		net, gst = room_net_rate(PROP_A, frappe.get_doc("Room Type", self.rt), price)
		return float(net) * (1 + float(gst) / 100) * nights

	def billed(self, doc):
		folio_mod.post_remaining_nights(doc)
		return sum(frappe.get_all("Folio", filters={"reservation": doc.name}, pluck="grand_total"))

	def matrix(self, kind, house="tax and levy inside", folio=True, posted=True):
		self.house(house)
		# posted=False: the folio posts its own figure for the nights (a cleaning
		# fee on top, the card), so once posted the total follows the folio
		for status, charged in (("Confirmed", 0), ("Checked In", 0), ("Checked In", 2))[:3 if posted else 2]:
			for price in (1234.5, 9000):
				with self.subTest(kind=kind, house=house, status=status, charged=charged, price=price):
					res = self.stay(kind, status)
					first = float(res.amount_after_tax)
					self.assertGreater(first, 0)
					for i in range(charged):
						folio_mod.post_room_night(res, d(i - 2))
					_, r, doc = self.go(res, d(2), price)
					self.close(r["amount_after_tax"], first + self.shown(price, 2))
					# extended again with the box left as it is: the last price
					p, r, doc = self.go(doc, d(3))
					self.close(r["amount_after_tax"], first + self.shown(price, 3))
					self.close(p["suggested_price"], price)
					# another price again, then the guest leaves earlier after all
					_, r, doc = self.go(doc, d(4), 2000)
					self.close(r["amount_after_tax"], first + self.shown(price, 3) + self.shown(2000, 1))
					api.amend_stay(doc.name, d(-2), d(3), confirm_price=1)
					doc = frappe.get_doc("Reservation", doc.name)
					self.close(doc.amount_after_tax, first + self.shown(price, 3))
					# an ordinary save changes nothing
					doc.save()
					self.close(doc.amount_after_tax, first + self.shown(price, 3))
					if folio and status == "Checked In":
						self.close(self.billed(doc), doc.amount_after_tax)
					frappe.db.set_value("Reservation", doc.name, "status", "Cancelled")

	def test_agreed_price(self):
		self.matrix("agreed")

	def test_agreed_price_with_cents(self):
		self.matrix("odd agreed")

	def test_agreed_price_tax_on_top(self):
		self.matrix("agreed", "tax on top")

	def test_agreed_price_with_a_cleaning_fee(self):
		self.matrix("agreed", "cleaning fee")

	def test_rate_card(self):
		self.matrix("card")

	def test_prices_typed_at_booking(self):
		self.matrix("typed")

	def test_airbnb_total(self):
		self.matrix("total")

	def test_airbnb_total_without_nightly_rates(self):
		self.matrix("bare total", folio=False, posted=False)

	def test_airbnb_total_that_covers_the_cleaning_fee(self):
		self.matrix("total", "cleaning fee", folio=False, posted=False)

	def test_rate_plan(self):
		self.matrix("rate plan")

	def test_voucher(self):
		self.matrix("voucher", folio=False)

	def test_long_stay_discount(self):
		self.matrix("long stay")

	def test_group_block_rate(self):
		group = frappe.get_doc({"doctype": "Group Booking", "property": PROP_A, "group_name": "UT Group",
		                        "check_in_date": d(-2), "check_out_date": d(0)}).insert(ignore_permissions=True)
		res = self.stay("agreed")
		res.db_set("group_booking", group.name)
		first = float(res.amount_after_tax)
		_, r, _ = self.go(frappe.get_doc("Reservation", res.name), d(1), 3000)
		self.close(r["amount_after_tax"], first + 3000)

	def test_the_box_left_alone(self):
		"""Nothing typed: the price the guest pays now, never a free night."""
		for kind, each in (("agreed", 3411), ("odd agreed", 5714.28), ("card", 5000),
		                   ("total", 4000), ("bare total", 4000), ("typed", 2501)):
			for sent in (False, True):  # box cleared, or sent as the screen filled it
				with self.subTest(kind=kind, sent=sent):
					res = self.stay(kind)
					first = float(res.amount_after_tax)
					box = api.extend_stay_preview(res.name, d(1))["suggested_price"]
					self.close(box, each)
					_, r, doc = self.go(res, d(1), box if sent else None)
					self.close(r["amount_after_tax"], first + each)
					self.close(self.billed(doc), doc.amount_after_tax) if kind != "bare total" else None
					frappe.db.set_value("Reservation", doc.name, "status", "Cancelled")

	def test_same_agreed_price_typed_after_another_price(self):
		_, r, doc = self.go(self.stay("agreed"), d(1), 3000)
		_, r, _ = self.go(doc, d(2), 3411)
		self.close(r["amount_after_tax"], 3 * 3411 + 3000)

	def test_a_complimentary_stay_stays_free(self):
		res = self.stay("total")
		frappe.db.set_value("Reservation", res.name, {"amount_after_tax": 0, "amount_before_tax": 0, "tax_amount": 0})
		_, r, _ = self.go(frappe.get_doc("Reservation", res.name), d(1))
		self.assertEqual(r["amount_after_tax"], 0)
		with self.assertRaisesRegex(frappe.ValidationError, "free of charge"):
			api.extend_stay(res.name, d(2), confirm_price=1, request_payment=0, night_price=3000)

	def test_a_taken_unit_is_still_refused(self):
		res = self.stay("agreed")
		make_reservation(PROP_A, self.rt, d(1), d(3), room=self.room, auto_price=1)
		with self.assertRaises(frappe.ValidationError):
			api.extend_stay(res.name, d(2), confirm_price=1, request_payment=0, night_price=3000)

	def test_a_voucher_added_later_is_still_a_choice(self):
		_, _, doc = self.go(self.stay("agreed"), d(1), 3000)
		doc.voucher = self.doc("Discount Voucher", voucher_code="LATER1", discount_type="Percent", value=10)
		with self.assertRaisesRegex(frappe.ValidationError, "voucher"):
			doc.save()

	def test_the_night_audit_never_adds_a_free_night(self):
		from kamra import night_audit, settings
		settings.write_kv(PROP_A, "na_auto_extend", 1)
		settings.clear_cache(PROP_A)
		res = self.stay("total")
		out = night_audit.auto_extend_departures(PROP_A, TODAY)
		self.assertEqual([o["extended"] for o in out if o["reservation"] == res.name], [True])
		self.close(frappe.db.get_value("Reservation", res.name, "amount_after_tax"), 12000)
