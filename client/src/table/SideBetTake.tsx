import { useEffect, useState } from 'react';

/** Taking a bet is binding, so it needs a second press, like folding when you can check. */
export function SideBetTake({ price, onTake }: { price: string; onTake: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(t);
  }, [armed]);

  return (
    <button
      type="button"
      className={`btn btn--quiet btn--sm ${armed ? 'is-armed' : ''}`}
      onClick={(e) => {
        if (e.detail > 1) return; // a double-click must not confirm
        setArmed(!armed);
        if (armed) onTake();
      }}
    >
      {armed ? 'Bekreft' : 'Vedde imot'} · {price}
    </button>
  );
}
