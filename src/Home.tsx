import { useRef, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "../convex/_generated/api";
import { navigate } from "./router";
import { errText, type Config } from "./types";

const SAMPLES = [
  {
    file: "n100.json",
    name: "n100",
    note: "4-core mini PC · 16 GiB RAM · 512 GB SSD · iGPU",
  },
  {
    file: "hp3070.json",
    name: "hp3070",
    note: "8-core laptop · 60 GiB RAM · 2 TB NVMe · RTX 3070 Mobile",
  },
  {
    file: "258v.json",
    name: "258v",
    note: "8-core Lunar Lake laptop · 31 GiB RAM · 1 TB NVMe · Arc 140V",
  },
  {
    file: "12900hk.json",
    name: "12900hk",
    note: "14-core gateway box · 62 GiB RAM · 2 TB SSD + 1 TB NVMe · iGPU",
  },
  {
    file: "desktop.json",
    name: "desktop",
    note: "Windows 11 desktop · 16-core i9-12900K · 64 GiB RAM · 4 NVMe SSDs · RTX 5070 Ti",
  },
  {
    file: "m1-mini.json",
    name: "m1-mini",
    note: "Mac mini M1 (macOS) · 8 cores · 8 GiB unified memory · 256 GB SSD · Apple M1 GPU",
  },
  {
    file: "partial.json",
    name: "partial",
    note: "a survey whose readings all failed: the could-not-tell case",
  },
];

export default function Home(props: { siteUrl: string; config: Config | undefined }) {
  const create = useMutation(api.surveys.create);
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [paste, setPaste] = useState("");
  const [copied, setCopied] = useState(false);

  const oneLiner = `curl -fsSL ${window.location.origin}/collect.py | python3 - --stdout | curl -fsS -X POST -H 'content-type: application/json' --data-binary @- ${props.siteUrl}/survey`;

  async function ingest(text: string, source: "upload" | "paste", label?: string) {
    setError(null);
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      setError("That file is not JSON. A survey is the survey.json the collector writes.");
      return;
    }
    try {
      setBusy("Reading the survey…");
      const res = await create({ raw, source, label });
      navigate(`/s/${res.id}`);
    } catch (e) {
      setBusy(null);
      setError(errText(e));
    }
  }

  async function demo(file: string, name: string) {
    setError(null);
    setBusy(`Loading the ${name} survey…`);
    try {
      const res = await fetch(`/samples/${file}`);
      if (!res.ok) throw new Error(`sample not found (${res.status})`);
      const raw = await res.json();
      const created = await create({ raw, source: "demo", label: name });
      navigate(`/s/${created.id}`);
    } catch (e) {
      setBusy(null);
      setError(errText(e));
    }
  }

  function onFiles(files: FileList | null) {
    const f = files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onerror = () => setError("Could not read that file.");
    reader.onload = () => void ingest(String(reader.result ?? ""), "upload", f.name.replace(/\.json$/i, ""));
    reader.readAsText(f);
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(oneLiner);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setError("Clipboard is blocked — select the command and copy it by hand.");
    }
  };

  return (
    <div className="page home">
      <section className="hero">
        <div className="eyebrow">hardware survey → plain-language verdict</div>
        <h1>
          What can this <span className="accent">machine</span> be?
        </h1>
        <p className="lede">
          Give Survey Desk a machine's hardware survey. The readings come back instantly — what fits,
          what misses by exactly how much, what nobody measured yet — and then you tell the desk what
          you want this machine to do, or let it suggest from the readings.
        </p>
      </section>

      {error && (
        <div className="alert" role="alert">
          {error}
        </div>
      )}
      {busy && <div className="loading">{busy}</div>}

      <section className="ingest">
        <div
          className={`card drop ${drag ? "drag" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            onFiles(e.dataTransfer.files);
          }}
        >
          <h2>Drop a survey.json</h2>
          <p className="muted">
            The file a survey stick writes — or <code>hermes denstead survey --live</code> on a
            running box.
          </p>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(e) => onFiles(e.target.files)}
          />
          <button className="btn" onClick={() => fileRef.current?.click()}>
            Pick a file
          </button>
          <button className="link-btn" onClick={() => setPasteOpen((v) => !v)}>
            {pasteOpen ? "Hide paste box" : "…or paste JSON"}
          </button>
          {pasteOpen && (
            <div className="paste">
              <textarea
                value={paste}
                onChange={(e) => setPaste(e.target.value)}
                placeholder='{"schema_version": 1, "compute": { ... }, ...}'
                rows={6}
                spellCheck={false}
              />
              <button className="btn" disabled={!paste.trim()} onClick={() => void ingest(paste, "paste")}>
                Read this survey
              </button>
            </div>
          )}
        </div>

        <div className="card">
          <h2>Survey a Linux box in one line</h2>
          <p className="muted">
            Runs the read-only collector, posts the JSON, prints a verdict link.
          </p>
          <pre className="snippet">
            <code>{oneLiner}</code>
          </pre>
          <button className="btn" onClick={() => void copy()}>
            {copied ? "Copied" : "Copy command"}
          </button>
          <p className="fineprint">
            The collector only reads (<code>/proc</code>, <code>lsblk</code>, <code>lspci</code>,{" "}
            <code>dmidecode</code>) and writes nothing but stdout. Nothing is changed on the box.
          </p>
        </div>

        <div className="card samples">
          <h2>Try a real survey</h2>
          <p className="muted">Collected from my own fleet with the same collector.</p>
          <ul className="sample-list">
            {SAMPLES.map((s) => (
              <li key={s.file}>
                <button className="sample" onClick={() => void demo(s.file, s.name)}>
                  <span className="sample-name">{s.name}</span>
                  <span className="sample-note">{s.note}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="explain">
        <h2>Three buckets, never two</h2>
        <div className="buckets-demo">
          <div className="bucket fits">
            <h3>Fits</h3>
            <p>Every prerequisite was measured and met.</p>
          </div>
          <div className="bucket misses">
            <h3>Close but not a fit</h3>
            <p>
              Measured and not met — with both sides of the gap: "needs 4 GiB RAM, this machine has
              2.00 GiB".
            </p>
          </div>
          <div className="bucket unknown">
            <h3>Could not tell</h3>
            <p>
              A prerequisite was not measured. That is a missing reading, not a no — the desk never
              turns silence into a rejection.
            </p>
          </div>
        </div>
      </section>

      <section className="how">
        <h2>How it works</h2>
        <ol className="how-steps">
          <li>
            <strong>Survey.</strong> A small stdlib-only collector reads the machine's identity,
            CPU, RAM, disks, GPU and firmware — partial readings are kept and named.
          </li>
          <li>
            <strong>Assess.</strong> Convex stores the survey and computes the verdict against the
            service catalog in realtime. The numbers are code; every claim quotes the measurement.
          </li>
          <li>
            <strong>Tell it what you want.</strong> The verdict lands you in the desk: say what this
            machine should become — a photo library, a Minecraft server, a VPN you can reach home
            from — or ask for suggestions from the readings. Add a model — any OpenAI-compatible
            endpoint, your key in your own browser — and a Mastra agent wires your goal to the
            catalog with tools over the same facts; without one the verdict, the suggestions and
            the buckets below still stand.
          </li>
        </ol>
      </section>
    </div>
  );
}
