import { useCallback, useEffect, useState } from "react";
import { getBalance, getLog, listAccounts } from "./api/client.js";
import { CommandPanel } from "./panels/CommandPanel.js";
import { LogPanel } from "./panels/LogPanel.js";
import { SettingsBar } from "./panels/SettingsBar.js";
import { TimeTravelPanel } from "./panels/TimeTravelPanel.js";
import { usePolling } from "./usePolling.js";

export function App() {
  const [selected, setSelected] = useState<string | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchAccounts = useCallback(() => listAccounts(), []);
  const { data: accounts, error: accountsError } = usePolling(fetchAccounts);

  const fetchBalance = useCallback(
    () => (selected === null ? Promise.resolve(null) : getBalance(selected)),
    [selected],
  );
  const { data: balance } = usePolling(fetchBalance);

  const fetchLog = useCallback(
    () => (selected === null ? Promise.resolve(null) : getLog(selected)),
    [selected],
  );
  const { data: log, error: logError } = usePolling(fetchLog);

  // Pick the first account once the list arrives.
  useEffect(() => {
    if (selected === null && accounts !== null && accounts.length > 0) setSelected(accounts[0].id);
  }, [selected, accounts]);

  const showError = useCallback((message: string) => setError(message), []);
  const shown = error ?? accountsError ?? logError;

  return (
    <div className="app">
      <header className="row between top">
        <h1>EvDb pg-boss sink</h1>
        <SettingsBar onError={showError} />
      </header>
      {shown !== null && (
        <div className="error" role="alert">
          {shown}
          <button className="ghost" onClick={() => setError(null)}>
            dismiss
          </button>
        </div>
      )}
      <CommandPanel
        accounts={accounts ?? []}
        selected={selected}
        onSelect={setSelected}
        balance={balance}
        onError={showError}
      />
      <div className="panes">
        <section className="pane">
          <h2>Log (live)</h2>
          {selected === null ? (
            <p className="dim">Pick or create an account.</p>
          ) : (
            <LogPanel log={log} hover={hover} onHover={setHover} onError={showError} />
          )}
        </section>
        <section className="pane">
          <h2>Time travel</h2>
          {selected === null ? (
            <p className="dim">Pick or create an account.</p>
          ) : (
            <TimeTravelPanel
              key={selected}
              accountId={selected}
              hover={hover}
              onHover={setHover}
              onError={showError}
            />
          )}
        </section>
      </div>
    </div>
  );
}
