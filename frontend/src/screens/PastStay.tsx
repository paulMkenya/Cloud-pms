/** Front Desk > Record a past stay: a guest who already stayed (or is still
 *  in the house) and was never entered - so revenue, owner statements and
 *  the guest's history are complete. The same step as the director's
 *  WhatsApp "record past …": the engine's own booking, check-in and
 *  check-out with the past date allowed, and nothing sent to the guest or
 *  the cleaners. Server: cloudtrade_hospitality.past_stay. */
import { useEffect, useMemo, useState, type ReactElement } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { Check, History } from "lucide-react"
import { Button } from "../components/ui/button"
import CountInput from "../components/CountInput"
import { call, getCurrentProperty, myProperties, serverError, type PropertyRow } from "../lib/api"
import { useT } from "../lib/i18n"

const M = "cloudtrade_hospitality.past_stay."
const MODES = ["M-Pesa", "Cash", "Bank Transfer", "Card"]
const CHANNELS = ["Direct", "Airbnb", "Booking.com", "Other"] as const
type Via = (typeof CHANNELS)[number]

const inputCls =
  "w-full min-w-0 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base sm:py-1.5 sm:text-sm " +
  "focus:outline-2 focus:outline-offset-1 focus:outline-brand-600"

function iso(d: Date) {
  return `${d.getFullYear()}-${`${d.getMonth() + 1}`.padStart(2, "0")}-${`${d.getDate()}`.padStart(2, "0")}`
}
const plus = (s: string, n: number) => {
  const d = new Date(s + "T00:00:00")
  d.setDate(d.getDate() + n)
  return iso(d)
}
const money = (n: number) => Math.round(n).toLocaleString()

interface Room { name: string; label: string }
interface Preview {
  problem: string | null
  nights: number
  status: "Checked Out" | "Checked In"
  check_in: string
  check_out: string
  closures: number
}
interface Recorded {
  reservation: string
  status: string
  total: number
  paid: number
  payment_mode: string | null
  balance: number
  nights: number
  folio?: string | null
}

export default function PastStay() {
  const { t } = useT()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const today = iso(new Date())
  const yesterday = plus(today, -1)
  const [props, setProps] = useState<PropertyRow[]>([])
  const [property, setProperty] = useState(params.get("property") || getCurrentProperty() || "")
  const [rooms, setRooms] = useState<Room[] | null>(null)
  const [via, setVia] = useState<Via>("Direct")
  const [paidHow, setPaidHow] = useState<"all" | "part" | "none">("all")
  const blank = () => ({
    room: params.get("room") || "",
    check_in: params.get("check_in") || yesterday,
    check_out: params.get("check_out") || today,
    guest_name: params.get("guest_name") || "",
    phone: params.get("phone") || "",
    adults: Number(params.get("adults")) || 2,
    children: Number(params.get("children")) || 0,
    rate: "", paid: "", mode: "M-Pesa", ref: "",
    channel: "", ota_total: "", ota_ref: "", note: "",
  })
  const [f, setF] = useState(blank)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<Recorded | null>(null)
  const set = (k: keyof ReturnType<typeof blank>, v: string | number) => setF((c) => ({ ...c, [k]: v }))

  useEffect(() => {
    document.title = t("Record a past stay")
  }, [t])
  useEffect(() => {
    myProperties()
      .then((rows) => {
        setProps(rows || [])
        setProperty((p) => (p && rows.some((r) => r.name === p) ? p : rows[0]?.name || ""))
      })
      .catch((e) => setError(serverError(e)))
  }, [])
  useEffect(() => {
    if (!property) return
    setRooms(null)
    call<Room[]>(M + "rooms", { property })
      .then((r) => {
        setRooms(r || [])
        setF((c) => ({ ...c, room: (r || []).some((x) => x.name === c.room) ? c.room : r?.[0]?.name || "" }))
      })
      .catch((e) => setError(serverError(e)))
  }, [property])
  useEffect(() => {
    setPreview(null)
    if (!property || !f.room || !f.check_in || !f.check_out) return
    const h = window.setTimeout(() => {
      call<Preview>(M + "preview", {
        property, room: f.room, check_in_date: f.check_in, check_out_date: f.check_out,
      }).then(setPreview).catch((e) => setError(serverError(e)))
    }, 250)
    return () => window.clearTimeout(h)
  }, [property, f.room, f.check_in, f.check_out])

  const direct = via === "Direct"
  const channel = via === "Other" ? f.channel.trim() : via
  const nights = preview?.nights ?? 0
  const total = direct ? (Number(f.rate) || 0) * nights : Number(f.ota_total) || 0
  const paid = !direct ? total : paidHow === "all" ? total : paidHow === "none" ? 0 : Math.min(total, Number(f.paid) || 0)
  const ready = useMemo(
    () => !!preview && !preview.problem && nights > 0 && !!f.guest_name.trim() && !!f.room &&
      (direct ? Number(f.rate) > 0 && (paidHow !== "part" || Number(f.paid) > 0) : total > 0 && !!channel),
    [preview, nights, f, direct, paidHow, total, channel],
  )

  async function submit() {
    setBusy(true)
    setError(null)
    try {
      const res = await call<Recorded>(M + "record_past_stay", {
        property, room: f.room, check_in_date: f.check_in, check_out_date: f.check_out,
        guest_name: f.guest_name.trim(), phone: f.phone.trim() || undefined,
        adults: f.adults, children: f.children,
        booked_via: direct ? "Direct" : channel,
        ...(direct
          ? { rate_per_night: Number(f.rate), paid, paid_mode: f.mode, paid_ref: f.ref.trim() || undefined }
          : { ota_total: total, ota_ref: f.ota_ref.trim() || undefined }),
        note: f.note.trim() || undefined,
      })
      setDone(res)
      window.dispatchEvent(new Event("kamra:unrecorded-changed"))
    } catch (e) {
      setError(serverError(e))
    } finally {
      setBusy(false)
    }
  }

  const field = (label: string, el: ReactElement, wide = false) => (
    <label className={`block min-w-0 ${wide ? "col-span-2" : ""}`}>
      <span className="mb-1 block text-xs font-medium text-zinc-500">{label}</span>
      {el}
    </label>
  )
  const money$ = (s: string) => s.replace(/[^\d.]/g, "")

  return (
    <div className="mx-auto max-w-2xl px-4 py-5 sm:px-6 sm:py-8">
      <h1 className="flex items-center gap-2 text-xl font-semibold text-zinc-900 sm:text-2xl">
        <History className="size-6 text-brand-700" aria-hidden /> {t("Record a past stay")}
      </h1>
      <p className="mt-1 text-sm text-zinc-500">
        {t("A guest who already stayed - or is still here - but was never entered. It is recorded as checked out (or checked in if they are still here), with the nights and what they paid. Nothing is sent to the guest or the cleaners.")}
      </p>

      {done ? (
        <div className="mt-6 rounded-2xl border border-emerald-200 bg-emerald-50 p-5">
          <p className="flex items-center gap-2 font-medium text-emerald-800">
            <Check className="size-5" aria-hidden /> {t("Recorded {name}", { name: done.reservation })} ·{" "}
            {done.status === "Checked Out" ? t("checked out") : t("checked in (still staying)")}
          </p>
          <p className="mt-2 text-sm text-emerald-900">
            {done.nights} {done.nights === 1 ? t("night") : t("nights")} · {t("Total")} <strong>{money(done.total)}</strong>
            {" · "}
            {done.paid ? `${t("paid")} ${money(done.paid)}${done.payment_mode ? ` (${t(done.payment_mode)})` : ""}` : t("nothing paid")}
            {done.balance > 0.5 && <> · {t("still owed")} <strong>{money(done.balance)}</strong></>}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            {done.folio && (
              <Button variant="ghost" onClick={() => navigate(`/billing/${done.folio}`)}>{t("Open the bill")}</Button>
            )}
            <Button
              onClick={() => {
                setDone(null)
                setF((c) => ({ ...blank(), room: c.room }))
                setPaidHow("all")
              }}
            >
              {t("Record another")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-6 space-y-4 rounded-2xl border border-zinc-200 bg-white p-4 sm:p-5">
          <div className="grid grid-cols-2 gap-3">
            {props.length > 1 && field(t("Property"), (
              <select className={inputCls} value={property} onChange={(e) => setProperty(e.target.value)}>
                {props.map((p) => <option key={p.name} value={p.name}>{p.property_name}</option>)}
              </select>
            ), true)}
            {field(t("Unit"), (
              <select className={inputCls} value={f.room} onChange={(e) => set("room", e.target.value)} disabled={!rooms}>
                {(rooms || []).map((r) => <option key={r.name} value={r.name}>{r.label}</option>)}
              </select>
            ), true)}
            {field(t("Checked in"), (
              <input type="date" className={inputCls} max={yesterday} value={f.check_in}
                onChange={(e) => {
                  const v = e.target.value
                  setF((c) => ({ ...c, check_in: v, check_out: c.check_out <= v ? plus(v, 1) : c.check_out }))
                }} />
            ))}
            {field(t("Checked out (or leaves)"), (
              <input type="date" className={inputCls} min={f.check_in ? plus(f.check_in, 1) : undefined}
                value={f.check_out} onChange={(e) => set("check_out", e.target.value)} />
            ))}
          </div>

          {preview?.problem ? (
            <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{preview.problem}</p>
          ) : preview ? (
            <p className="rounded-lg bg-zinc-50 px-3 py-2 text-sm text-zinc-700">
              {preview.check_in} → {preview.check_out} · {nights} {nights === 1 ? t("night") : t("nights")} ·{" "}
              {preview.status === "Checked Out" ? t("recorded as checked out") : t("recorded as checked in - the guest is still here")}
              {preview.closures > 0 && (
                <span className="block text-xs text-zinc-500">
                  {t("Those nights are closed on the calendar now - recording opens them for this guest only.")}
                </span>
              )}
            </p>
          ) : null}

          <div role="radiogroup" aria-label={t("Booked via")} className="grid grid-cols-4 gap-1 rounded-lg bg-zinc-100 p-1 text-sm">
            {CHANNELS.map((v) => (
              <button key={v} type="button" role="radio" aria-checked={via === v} onClick={() => setVia(v)}
                className={`rounded-md px-2 py-1.5 font-medium max-sm:min-h-10 ${via === v ? "bg-white text-zinc-900 shadow-sm" : "text-zinc-600"}`}>
                {v === "Direct" ? t("Direct guest") : t(v)}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-3">
            {field(t("Guest name"), <input className={inputCls} value={f.guest_name} onChange={(e) => set("guest_name", e.target.value)} />, true)}
            {field(t("Phone (optional)"), <input className={inputCls} inputMode="tel" placeholder="0712 345 678" value={f.phone} onChange={(e) => set("phone", e.target.value)} />, true)}
            {field(t("Adults"), <CountInput min={1} className={inputCls} value={f.adults} onChange={(n) => set("adults", n)} />)}
            {field(t("Children"), <CountInput min={0} className={inputCls} value={f.children} onChange={(n) => set("children", n)} />)}

            {direct ? (
              <>
                {field(t("Price per night (KES)"), <input inputMode="decimal" className={inputCls} value={f.rate} onChange={(e) => set("rate", money$(e.target.value))} />, true)}
                <div className="col-span-2">
                  <span className="mb-1 block text-xs font-medium text-zinc-500">{t("What the guest paid")}</span>
                  <div role="radiogroup" className="grid grid-cols-3 gap-1 rounded-lg bg-zinc-100 p-1 text-sm">
                    {([["all", t("All of it")], ["part", t("Part")], ["none", t("Nothing yet")]] as const).map(([k, label]) => (
                      <button key={k} type="button" role="radio" aria-checked={paidHow === k} onClick={() => setPaidHow(k)}
                        className={`rounded-md px-2 py-1.5 font-medium max-sm:min-h-10 ${paidHow === k ? "bg-white text-zinc-900 shadow-sm" : "text-zinc-600"}`}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                {paidHow === "part" && field(t("Amount paid (KES)"), <input inputMode="decimal" className={inputCls} value={f.paid} onChange={(e) => set("paid", money$(e.target.value))} />, true)}
                {paidHow !== "none" && field(t("Paid by"), (
                  <select className={inputCls} value={f.mode} onChange={(e) => set("mode", e.target.value)}>
                    {MODES.map((m) => <option key={m} value={m}>{t(m)}</option>)}
                  </select>
                ))}
                {paidHow !== "none" && field(t("Reference (e.g. M-Pesa code)"), <input className={inputCls} value={f.ref} onChange={(e) => set("ref", e.target.value)} />)}
              </>
            ) : (
              <>
                {via === "Other" && field(t("Booked on (site name)"), <input className={inputCls} placeholder="Expedia" value={f.channel} onChange={(e) => set("channel", e.target.value)} />, true)}
                {field(t("{channel} total (KES)", { channel: channel || t("Channel") }), <input inputMode="decimal" className={inputCls} value={f.ota_total} onChange={(e) => set("ota_total", money$(e.target.value))} />)}
                {field(t("Confirmation code"), <input className={inputCls} value={f.ota_ref} onChange={(e) => set("ota_ref", e.target.value)} />)}
              </>
            )}
            {field(t("Note (optional)"), <input className={inputCls} value={f.note} onChange={(e) => set("note", e.target.value)} />, true)}
          </div>

          {total > 0 && nights > 0 && (
            <p className="text-sm text-zinc-700">
              {direct ? <>{money(Number(f.rate))} × {nights} = </> : null}
              {t("Total")} <strong>{money(total)}</strong>
              {direct
                ? paid > 0
                  ? <> · {t("paid")} <strong>{money(paid)}</strong>{total - paid > 0.5 ? <> · {t("still owed")} <strong>{money(total - paid)}</strong></> : <> · {t("nothing owed")}</>}</>
                  : <> · {t("nothing paid yet")}</>
                : <> · {t("paid to {channel}, nothing due", { channel })}</>}
            </p>
          )}

          {error && <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}
          <div className="flex gap-2">
            <Button disabled={busy || !ready} onClick={() => void submit()} className="max-sm:min-h-11">
              {busy ? t("Recording…") : t("Record past stay")}
            </Button>
          </div>
          <p className="text-xs text-zinc-400">{t("Nothing is sent to the guest or the cleaners. The unit's status today is not changed.")}</p>
        </div>
      )}
    </div>
  )
}
