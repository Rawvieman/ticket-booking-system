import axios from "axios";
import { useEffect, useRef, useState } from "react";
import "./App.css";
import { createBooking, getTiers, type Tier } from "./api";

const MAX_PER_TIER = 10;

const formatPrice = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

function App() {
  const [tiers, setTiers] = useState<Tier[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  // Mocked user: the assignment has no authentication.
  const [userId, setUserId] = useState("user-1");
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [simulatePaymentFailure, setSimulatePaymentFailure] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(
    null,
  );
  // One key per booking attempt. It is kept while the outcome is unknown, so
  // trying again cannot book twice, and cleared once the server has answered.
  const idempotencyKey = useRef<string | null>(null);

  const loadTiers = () =>
    getTiers()
      .then(setTiers)
      .catch(() => setLoadFailed(true));

  useEffect(() => {
    loadTiers();
  }, []);

  if (loadFailed)
    return <p role="alert">Could not load tickets. Please refresh.</p>;
  if (!tiers) return <p>Loading tickets…</p>;

  // A selection can never exceed what is left, even after availability drops.
  const rows = tiers.map((tier) => {
    const max = Math.min(MAX_PER_TIER, tier.available);
    return { tier, max, quantity: Math.min(quantities[tier.code] ?? 0, max) };
  });

  const totalCents = rows.reduce(
    (sum, row) => sum + row.quantity * row.tier.priceCents,
    0,
  );

  const setQuantity = (code: string, quantity: number) =>
    setQuantities({ ...quantities, [code]: quantity });

  const handleSubmit = async () => {
    setSubmitting(true);
    setResult(null);
    idempotencyKey.current ??= crypto.randomUUID();
    try {
      const booking = await createBooking(
        {
          userId,
          items: rows
            .filter((row) => row.quantity > 0)
            .map((row) => ({ tier: row.tier.code, quantity: row.quantity })),
          simulatePaymentFailure,
        },
        idempotencyKey.current,
      );
      const count = booking.tickets.length;
      setQuantities({});
      setResult({
        ok: true,
        message: `Booking confirmed: ${count} ${count === 1 ? "ticket" : "tickets"} for ${formatPrice(booking.totalCents)}.`,
      });
    } catch (err) {
      const response = axios.isAxiosError(err) ? err.response : undefined;
      if (!response || response.status >= 500) {
        setResult({
          ok: false,
          message: "Something went wrong. Please try again.",
        });
        setSubmitting(false);
        // return before the key is cleared, so a retry reuses it.
        return;
      }
      // 409 sold out, 402 payment failed, 400 invalid request use the servers error message.
      setResult({
        ok: false,
        message: response.data.error ?? "Something went wrong.",
      });
    }
    // The server gave a final answer, so the next booking is a new attempt.
    idempotencyKey.current = null;
    await loadTiers();
    setSubmitting(false);
  };

  return (
    <main>
      <header className="page-header">
        <h1>Concert tickets</h1>
        <label className="user-field">
          Booking as
          <input
            form="booking-form"
            required
            value={userId}
            onChange={(event) => setUserId(event.target.value)}
          />
        </label>
      </header>

      <form
        id="booking-form"
        onSubmit={(event) => {
          event.preventDefault();
          handleSubmit();
        }}
      >
        <ul className="tier-list">
          {rows.map(({ tier, max, quantity }) => (
            <li
              key={tier.code}
              className={
                tier.available === 0 ? "tier-row sold-out" : "tier-row"
              }
            >
              <div>
                <h2>{tier.name}</h2>
                <p className="muted">
                  {formatPrice(tier.priceCents)} ·{" "}
                  {tier.available === 0 ? "Sold out" : `${tier.available} left`}
                </p>
              </div>
              <div
                className="stepper"
                role="group"
                aria-label={`${tier.name} quantity`}
              >
                <button
                  type="button"
                  aria-label={`Remove one ${tier.name} ticket`}
                  disabled={quantity === 0}
                  onClick={() => setQuantity(tier.code, quantity - 1)}
                >
                  −
                </button>
                <output>{quantity}</output>
                <button
                  type="button"
                  aria-label={`Add one ${tier.name} ticket`}
                  disabled={quantity >= max}
                  onClick={() => setQuantity(tier.code, quantity + 1)}
                >
                  +
                </button>
              </div>
            </li>
          ))}
        </ul>

        <label className="checkbox">
          <input
            type="checkbox"
            checked={simulatePaymentFailure}
            onChange={(event) =>
              setSimulatePaymentFailure(event.target.checked)
            }
          />
          Simulate payment failure
        </label>

        <div className="summary">
          <p>
            Total <strong>{formatPrice(totalCents)}</strong>
          </p>
          <button
            type="submit"
            className="book-button"
            disabled={totalCents === 0 || submitting}
          >
            {submitting ? "Booking…" : "Book tickets"}
          </button>
        </div>

        {result && (
          <p
            role={result.ok ? "status" : "alert"}
            className={result.ok ? "result result-ok" : "result result-error"}
          >
            {result.message}
          </p>
        )}
      </form>
    </main>
  );
}

export default App;
