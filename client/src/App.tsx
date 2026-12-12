import { useEffect, useState } from "react";
import "./App.css";
import { getTiers, type Tier } from "./api";

function App() {
  const [tiers, setTiers] = useState<Tier[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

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
  return tiers.map((tier) => (
    <div key={tier.code}>
      <h1>{tier.name}</h1>
      <h3>Available tickets: {tier.available}</h3>
      <h4>Price: {(tier.priceCents / 100).toLocaleString()}</h4>
    </div>
  ));
}

export default App;
