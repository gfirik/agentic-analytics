// The viewer (interfaces §5): upload → live progress (stages light up as they run) → metric confirmation →
// the embedded report with follow-up questions. Hash routes keep it a static bundle that `aa serve` can host at `/`.
import { useEffect, useMemo, useState } from "react";
import { createApi } from "./api.ts";
import { JobPage } from "./job-page.tsx";
import { UploadPage } from "./upload-page.tsx";

function useRoute(): string {
  const [hash, setHash] = useState(() => (typeof location === "undefined" ? "" : location.hash));
  useEffect(() => {
    const on = () => setHash(location.hash);
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return hash;
}

function tokenFromStorage(): string | undefined {
  try {
    return localStorage.getItem("aa-token") ?? undefined;
  } catch {
    return undefined;
  }
}

export function App() {
  const route = useRoute();
  const api = useMemo(() => createApi("", tokenFromStorage()), []);
  const job = /^#\/jobs\/([\w-]+)/.exec(route)?.[1];
  return (
    <main>
      <header>
        <a href="#/">agentic-analytics</a>
      </header>
      {job ? <JobPage key={job} api={api} jobId={job} /> : <UploadPage api={api} />}
    </main>
  );
}
