import { useState } from "react";
import { deposit, withdraw } from "../api/client.js";
import type { AccountSummary, BalanceResponse } from "../api/types.js";
import { formatAmount, isNegative } from "../format.js";

const ACCOUNT_ID = /^[a-zA-Z0-9_-]{1,64}$/;

type Props = {
  accounts: AccountSummary[];
  selected: string | null;
  onSelect: (id: string) => void;
  balance: BalanceResponse | null;
  onError: (message: string) => void;
};

export function CommandPanel({ accounts, selected, onSelect, balance, onError }: Props) {
  const [amount, setAmount] = useState("100");
  const [busy, setBusy] = useState(false);
  const current = accounts.find((a) => a.id === selected);
  // A new account only shows in the list after its first event.
  const options = selected !== null && current === undefined ? [{ id: selected }] : [];

  const addAccount = (): void => {
    const id = window.prompt("New account id (letters, digits, - or _, up to 64)");
    if (id === null) return;
    if (!ACCOUNT_ID.test(id)) {
      onError("account id must be 1-64 chars: letters, digits, '-' or '_'");
      return;
    }
    onSelect(id);
  };

  const send = (command: typeof deposit): void => {
    const value = Number(amount);
    if (selected === null || !Number.isFinite(value) || value <= 0) {
      onError("pick an account and enter an amount above 0");
      return;
    }
    setBusy(true);
    command(selected, value)
      .catch((e: Error) => onError(e.message))
      .finally(() => setBusy(false));
  };

  const calculated = balance?.balance ?? null;
  return (
    <div className="card commands">
      <div className="row">
        <label>
          Account
          <select value={selected ?? ""} onChange={(e) => onSelect(e.target.value)}>
            {selected === null && <option value="">select...</option>}
            {[...accounts, ...options].map((a) => (
              <option key={a.id} value={a.id}>
                {a.id}
              </option>
            ))}
          </select>
        </label>
        <button onClick={addAccount}>+ new</button>
        {current?.stuck === true && (
          <span className="badge stuck" title="A failed job blocks this account's queue">
            stuck
          </span>
        )}
      </div>
      <div className="row">
        <label>
          Amount
          <input
            type="number"
            min={0.01}
            step={0.01}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </label>
        <button
          className="primary"
          disabled={busy || selected === null}
          onClick={() => send(deposit)}
        >
          Deposit
        </button>
        <button disabled={busy || selected === null} onClick={() => send(withdraw)}>
          Withdraw
        </button>
      </div>
      <div className="balance">
        <span className="dim">Calculated balance:</span>{" "}
        <strong className={calculated !== null && isNegative(calculated.amount) ? "neg" : ""}>
          {calculated === null ? "not calculated yet" : formatAmount(calculated.amount)}
        </strong>{" "}
        {balance !== null && <span className="dim">(lag: {balance.lagEvents})</span>}
      </div>
    </div>
  );
}
