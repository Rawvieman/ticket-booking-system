import { useEffect, useState } from "react";
import "./App.css";
import { getTiers, type Tier } from "./api";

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
          // The booking request goes here.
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
            disabled={totalCents === 0}
          >
            Book tickets
          </button>
        </div>
      </form>
    </main>
  );
}

export default App;
