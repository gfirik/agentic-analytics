// What the page shows when the engine refuses or can't be reached, with the way out of it.
import { type FormEvent, useState } from "react";
import { ApiError, errorText } from "./api.ts";

/** Asks for the API token after a 401 and keeps it in this browser (`aa-token`), then reloads with it. */
export function TokenForm() {
  const [token, setToken] = useState("");
  const [blocked, setBlocked] = useState(false);
  const save = (e: FormEvent) => {
    e.preventDefault();
    try {
      localStorage.setItem("aa-token", token.trim());
    } catch {
      // Storage is blocked (a private window): the token can't be kept, so say so instead of reloading in a loop.
      setBlocked(true);
      return;
    }
    location.reload();
  };
  return (
    <form onSubmit={save} className="token">
      <label>
        Access token
        <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" />
      </label>
      <button type="submit" disabled={!token.trim()}>
        Save and reload
      </button>
      {blocked ? <p className="error">This browser won't store the token; allow site data for this page.</p> : null}
    </form>
  );
}

/** A failed call, said in the page; a 401 also offers the token field. */
export function Failure({ error }: { error: unknown }) {
  return (
    <>
      <p className="error">{errorText(error)}</p>
      {error instanceof ApiError && error.status === 401 ? <TokenForm /> : null}
    </>
  );
}
