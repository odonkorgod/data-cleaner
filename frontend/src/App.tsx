import { Fragment, useEffect, useMemo, useState } from "react";
import { analyze, transform } from "./api";
import HowItWorks, { DOCS_HASH } from "./HowItWorks";
import {
  cutoffProblem,
  initialCutoffs,
  ordinal,
  outlierStep,
  parseBound,
  rangeProblem,
  resolveCutoffs,
  shareOutside,
} from "./cutoffs";
import type {
  AnalyzeResponse,
  CaseStyle,
  Category,
  Choice,
  CutoffChoice,
  CutoffMethod,
  FixStep,
  Issue,
  NumberSummary,
  OutlierCutoffs,
  ReviewChoice,
  SparseColumn,
  RuleChoice,
  ValidityRule,
  ValueReview,
} from "./types";

/** The groups issues are summarised under, in display order. */
const CATEGORIES: { id: Category; label: string; hint: string; unit: string }[] = [
  { id: "missingness", label: "Missingness", hint: "Empty cells, or text like “N/A” or “NULL”.", unit: "cell" },
  {
    id: "inconsistent",
    label: "Inconsistent data",
    hint: "The same value written differently: case, spacing, punctuation or typos.",
    unit: "cell",
  },
  {
    id: "invalid",
    label: "Invalid values",
    hint: "Numbers that break a rule, like a negative age.",
    unit: "cell",
  },
  {
    id: "outliers",
    label: "Outliers",
    hint: "Numbers far outside the column's usual range.",
    unit: "cell",
  },
  {
    id: "type_mismatch",
    label: "Data type mismatch",
    hint: "Text in columns that otherwise hold numbers.",
    unit: "cell",
  },
  {
    id: "duplicates",
    label: "Duplicate rows",
    hint: "Rows that exactly repeat another row.",
    unit: "extra row",
  },
];

function plural(n: number, word: string): string {
  return `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;
}

function percent(count: number, rows: number): string {
  if (rows === 0) return "";
  const p = (count / rows) * 100;
  return p < 1 ? "(<1%)" : `(${Math.round(p)}%)`;
}

function buildSteps(issues: Issue[], choices: Record<string, Choice>): FixStep[] {
  const steps: FixStep[] = [];
  for (const issue of issues) {
    const choice = choices[issue.id];
    const fix = issue.fixes.find((f) => f.id === choice?.fixId);
    if (!fix || !fix.step) continue; // "leave as is"
    if (fix.step.op === "fill_nulls" && fix.needs_value) {
      steps.push({ ...fix.step, value: choice.value });
    } else if (fix.step.op === "standardize_values" && choice.review) {
      const { case: style, merge, rename } = choice.review;
      steps.push({ ...fix.step, case: style, merge, rename });
    } else if (fix.step.op === "fix_outliers" && choice.cutoffs) {
      steps.push(outlierStep(fix.step, choice.cutoffs));
    } else if (fix.step.op === "fix_invalid" && choice.rule) {
      const { min, max } = choice.rule;
      steps.push({ ...fix.step, min: parseBound(min), max: parseBound(max) });
    } else {
      steps.push(fix.step);
    }
  }
  return steps;
}

const CASE_LABELS: Record<CaseStyle, string> = {
  title: "Title Case",
  upper: "UPPERCASE",
  lower: "lowercase",
  keep: "As written (most common spelling)",
};

/** The starting point for a review: the column's own case style and our suggested merges. */
function initialReview(review: ValueReview): ReviewChoice {
  const merge: Record<string, string> = {};
  for (const v of review.values) if (v.suggestion) merge[v.key] = v.suggestion;
  return { case: review.case, merge, rename: {} };
}

/** A value the user chose to type themselves but left empty. */
function emptyOwnValue(review: ReviewChoice): boolean {
  return Object.values(review.rename).some((text) => text.trim() === "");
}

// The "Merge into" option for typing your own value. Keys are case-folded, so an uppercase
// name can never clash with one.
const OWN_VALUE = "OWN";

/** A fresh choice for an issue: "leave as is", with any review or cut-offs at their start. */
function initialChoice(issue: Issue): Choice {
  return {
    fixId: "leave",
    value: "",
    ...(issue.review ? { review: initialReview(issue.review) } : {}),
    ...(issue.cutoffs ? { cutoffs: initialCutoffs(issue.cutoffs) } : {}),
    ...(issue.rule ? { rule: initialRule(issue.rule) } : {}),
  };
}

function initialRule(rule: ValidityRule): RuleChoice {
  return {
    min: rule.min === null ? "" : String(rule.min),
    max: rule.max === null ? "" : String(rule.max),
  };
}

const USER_RULE = "rule:";

function option(id: string, label: string, step: FixStep | null) {
  return { id, label, step, needs_value: false, recommended: false };
}

/** A rule the user added, shaped like a detected issue so the rest of the page treats it alike. */
function userRuleIssue(column: string): Issue {
  const step = { op: "fix_invalid" as const, column, min: null, max: null };
  return {
    id: `${USER_RULE}${column}`,
    type: "invalid_values",
    category: "invalid",
    title: `Your rule for '${column}'`,
    columns: [column],
    count: 0,
    detail: null,
    samples: [],
    review: null,
    cutoffs: null,
    rule: { min: null, max: null, reason: "", source: "user" },
    fixes: [
      option("clear", "Clear (leave empty)", { ...step, action: "clear" }),
      option("drop_rows", "Drop rows that have them", { ...step, action: "drop_rows" }),
      option("leave", "Leave as is", null),
    ],
  };
}

function RulePanel({
  issue,
  choice,
  summary,
  onChange,
  onRemove,
}: {
  issue: Issue;
  choice: Choice;
  summary: NumberSummary | undefined;
  onChange: (next: RuleChoice) => void;
  onRemove?: () => void;
}) {
  const rule = issue.rule!;
  const typed = choice.rule!;
  const problem = rangeProblem(typed.min, typed.max, "Limit");
  const min = parseBound(typed.min);
  const max = parseBound(typed.max);

  // The suggested rule's count is exact; an edited or added rule is estimated.
  const exact = rule.source !== "user" && min === rule.min && max === rule.max;
  const share = problem || exact || !summary ? null : shareOutside(summary, min, max);
  const amount = exact
    ? `${issue.count.toLocaleString()} value${issue.count === 1 ? "" : "s"}`
    : share === null
      ? null
      : share === 0
        ? "no values"
        : share < 0.01
          ? "<1% of values"
          : `≈ ${Math.round(share * 100)}% of values`;
  const verb =
    choice.fixId === "clear" ? "Clears" : choice.fixId === "drop_rows" ? "Drops" : "Affects";

  const set = (patch: Partial<RuleChoice>) => onChange({ ...typed, ...patch });

  return (
    <details className="review" open={rule.source === "user"}>
      <summary>
        Rule{problem ? "" : `: ${rangeText(min, max)}`}
        {rule.source === "user" ? " (yours)" : ""}
      </summary>
      <div className="cutoff-inputs">
        <label>
          Min
          <input
            type="text"
            inputMode="decimal"
            placeholder="No limit"
            value={typed.min}
            onChange={(e) => set({ min: e.target.value })}
          />
        </label>
        <label>
          Max
          <input
            type="text"
            inputMode="decimal"
            placeholder="No limit"
            value={typed.max}
            onChange={(e) => set({ max: e.target.value })}
          />
        </label>
      </div>
      {/* The reason explains the suggested rule, so it goes once the rule is edited. */}
      {rule.reason && exact && <p className="note">{rule.reason}</p>}
      {problem ? (
        <p className="error note">{problem}</p>
      ) : (
        amount && <p className="note">{`${verb} ${amount}`}</p>
      )}
      {onRemove && (
        <button className="link-button remove" onClick={onRemove}>
          Remove rule
        </button>
      )}
    </details>
  );
}

function formatNumber(n: number): string {
  return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

/** "23 to 64", "from 23", "up to 64". */
function rangeText(lower: number | null, upper: number | null): string {
  if (lower !== null && upper !== null) return `${formatNumber(lower)} to ${formatNumber(upper)}`;
  return lower !== null ? `from ${formatNumber(lower)}` : `up to ${formatNumber(upper ?? 0)}`;
}

const METHOD_LABELS: Record<CutoffMethod, string> = {
  usual: "Usual range",
  percentile: "Percentiles",
  own: "My own values",
};

// Above this share of values, changing them deserves a second look.
const WARN_SHARE = 0.1;

function CutoffPanel({
  issue,
  info,
  choice,
  onChange,
}: {
  issue: Issue;
  info: OutlierCutoffs;
  choice: Choice;
  onChange: (next: CutoffChoice) => void;
}) {
  const cut = choice.cutoffs!;
  const problem = cutoffProblem(cut);
  const range = problem ? null : resolveCutoffs(info, cut);
  const pct = cut.method === "percentile";

  // The usual range's count is exact; anything else is estimated from the quantiles.
  const exact = cut.method === "usual";
  const share = range
    ? exact
      ? issue.count / info.values
      : shareOutside(info, range.lower, range.upper)
    : 0;
  const amount = exact
    ? `${issue.count.toLocaleString()} value${issue.count === 1 ? "" : "s"}`
    : share === 0
      ? "no values"
      : share < 0.01
        ? "<1% of values"
        : `≈ ${Math.round(share * 100)}% of values`;
  const verb = choice.fixId === "cap" ? "Caps" : choice.fixId === "drop_rows" ? "Drops" : "Affects";
  const preview = `${verb} ${amount}`;

  // "usual range, 23 to 64" / "1st to 99th percentile (≈ 21 to 68)" / "up to the 99th
  // percentile (≈ 68)" / "my own values, from 0".
  let summary = "Cut-offs";
  if (range && pct) {
    const lowerPct = cut.lowerPct.trim() ? ordinal(Number(cut.lowerPct)) : null;
    const upperPct = cut.upperPct.trim() ? ordinal(Number(cut.upperPct)) : null;
    const which =
      lowerPct && upperPct
        ? `${lowerPct}–${upperPct} percentile`
        : lowerPct
          ? `from the ${lowerPct} percentile`
          : `up to the ${upperPct} percentile`;
    const values =
      range.lower !== null && range.upper !== null
        ? rangeText(range.lower, range.upper)
        : formatNumber((range.lower ?? range.upper)!);
    summary = `Cut-offs: ${which} (≈ ${values})`;
  } else if (range) {
    const usual = cut.method === "usual" ? " (usual range)" : "";
    summary = `Cut-offs: ${rangeText(range.lower, range.upper)}${usual}`;
  }

  const set = (patch: Partial<CutoffChoice>) => onChange({ ...cut, ...patch });
  const labelFor = (side: string) => `${side}${pct ? " %" : ""}`;

  return (
    <details className="review">
      <summary>{summary}</summary>
      <label className="case-picker">
        <select
          aria-label="How to set the cut-offs"
          value={cut.method}
          onChange={(e) => set({ method: e.target.value as CutoffMethod })}
        >
          <option value="usual">{METHOD_LABELS.usual}</option>
          <option value="percentile" disabled={!info.percentiles_ok}>
            {METHOD_LABELS.percentile}
            {info.percentiles_ok ? "" : " (needs 100+ values)"}
          </option>
          <option value="own">{METHOD_LABELS.own}</option>
        </select>
      </label>
      {cut.method !== "usual" && (
        <>
          <div className="cutoff-inputs">
            <label>
              {labelFor("Lower")}
              <input
                type="text"
                inputMode="decimal"
                placeholder="No limit"
                value={pct ? cut.lowerPct : cut.lower}
                onChange={(e) => set(pct ? { lowerPct: e.target.value } : { lower: e.target.value })}
              />
            </label>
            <label>
              {labelFor("Upper")}
              <input
                type="text"
                inputMode="decimal"
                placeholder="No limit"
                value={pct ? cut.upperPct : cut.upper}
                onChange={(e) => set(pct ? { upperPct: e.target.value } : { upper: e.target.value })}
              />
            </label>
          </div>
        </>
      )}
      {problem ? (
        <p className="error note">{problem}</p>
      ) : (
        <p className="note">{preview}</p>
      )}
      {!problem && share > WARN_SHARE && (
        <p className="warn note">That changes a lot of values. Check the cut-offs.</p>
      )}
    </details>
  );
}

function ReviewPanel({
  review,
  choice,
  onChange,
}: {
  review: ValueReview;
  choice: ReviewChoice;
  onChange: (next: ReviewChoice) => void;
}) {
  const byKey = new Map(review.values.map((v) => [v.key, v]));
  // How a value will be written: the user's own text (trimmed, as the server writes it), or in
  // the chosen case style.
  const shown = (key: string) =>
    choice.rename[key]?.trim() || (byKey.get(key)?.display[choice.case] ?? key);
  const merged = Object.keys(choice.merge).length;
  const renamed = Object.keys(choice.rename).length;

  function pick(key: string, option: string) {
    const merge = { ...choice.merge };
    const rename = { ...choice.rename };
    if (option === OWN_VALUE) {
      delete merge[key];
      // Start from how it's written now, so a small fix is a small edit.
      rename[key] = byKey.get(key)?.display[choice.case] ?? key;
    } else if (option === "") {
      delete merge[key];
      delete rename[key];
    } else {
      delete rename[key]; // it takes the spelling of the value it's merged into
      merge[key] = option;
      // Anything merged into this value follows it, so merges never chain.
      for (const [k, t] of Object.entries(merge)) if (t === key) merge[k] = option;
    }
    onChange({ ...choice, merge, rename });
  }

  const counts = [
    merged > 0 ? `${merged} merged` : "",
    renamed > 0 ? `${renamed} typed` : "",
  ].filter(Boolean);

  return (
    <details className="review">
      <summary>
        Review {review.values.length} values{counts.map((c) => ` · ${c}`).join("")}
      </summary>
      <label className="case-picker">
        Write values in
        <select
          value={choice.case}
          onChange={(e) => onChange({ ...choice, case: e.target.value as CaseStyle })}
        >
          {(Object.keys(CASE_LABELS) as CaseStyle[]).map((c) => (
            <option key={c} value={c}>
              {CASE_LABELS[c]}
              {c === review.case ? " (most common)" : ""}
            </option>
          ))}
        </select>
      </label>
      <div className="table-wrap review-list">
        <table className="values">
          <thead>
            <tr>
              <th>Value</th>
              <th>Rows</th>
              <th>Merge into</th>
            </tr>
          </thead>
          <tbody>
            {review.values.map((v) => {
              const target = choice.merge[v.key] ?? "";
              const own = choice.rename[v.key];
              const written = v.display[choice.case];
              return (
                <tr key={v.key} className={target ? "merged" : undefined}>
                  <td className="value">{written}</td>
                  <td className="rows">{v.count.toLocaleString()}</td>
                  <td>
                    <select
                      aria-label={`Merge ${written} into`}
                      value={own !== undefined ? OWN_VALUE : target}
                      onChange={(e) => pick(v.key, e.target.value)}
                    >
                      <option value="">Keep as its own value</option>
                      <option value={OWN_VALUE}>My own value…</option>
                      {review.values
                        .filter((o) => o.key !== v.key && !choice.merge[o.key])
                        .map((o) => (
                          <option key={o.key} value={o.key}>
                            {shown(o.key)}
                          </option>
                        ))}
                    </select>
                    {own !== undefined && (
                      <input
                        type="text"
                        className="own-value"
                        aria-label={`New value for ${written}`}
                        placeholder="Type a value"
                        maxLength={500}
                        value={own}
                        onChange={(e) =>
                          onChange({ ...choice, rename: { ...choice.rename, [v.key]: e.target.value } })
                        }
                      />
                    )}
                    {v.suggestion && own === undefined && (
                      <span className="suggestion">
                        Suggested: {shown(v.suggestion)} ({v.reason?.toLowerCase()})
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/** "Empty" or "64% empty". Never rounds up to 100% unless every cell is empty. */
function emptyShare(missing: number, rows: number): string {
  if (missing >= rows) return "Empty";
  return `${Math.min(99, Math.round((missing / rows) * 100))}% empty`;
}

/** The mostly empty columns being removed, each with a way to keep it. */
function SparseNotice({
  columns,
  rows,
  kept,
  onChange,
}: {
  columns: SparseColumn[];
  rows: number;
  kept: string[];
  onChange: (kept: string[]) => void;
}) {
  const removed = columns.filter((c) => !kept.includes(c.column)).length;
  const toggle = (column: string) =>
    onChange(kept.includes(column) ? kept.filter((c) => c !== column) : [...kept, column]);
  return (
    // Closed by default: the count is the news, the list is there to check or undo.
    <details className="notice">
      <summary>
        <h2>
          {removed > 0
            ? `Removing ${plural(removed, "mostly empty column")}`
            : "Keeping all mostly empty columns"}
          {removed > 0 && kept.length > 0 && (
            <span className="muted"> · {kept.length.toLocaleString()} kept</span>
          )}
        </h2>
      </summary>
      <div className="intro">
        <p className="hint">At least half their cells are empty. Keep any you need.</p>
        {columns.length > 1 && (
          <button
            className="link-button"
            onClick={() => onChange(removed > 0 ? columns.map((c) => c.column) : [])}
          >
            {removed > 0 ? "Keep all" : "Remove all"}
          </button>
        )}
      </div>
      <ul>
        {columns.map((c) => {
          const isKept = kept.includes(c.column);
          return (
            <li key={c.column} className={isKept ? undefined : "removed"}>
              <span className="name">{c.column}</span>
              <span className="muted">
                {emptyShare(c.missing, rows)}
                {c.unnamed ? " · no header" : ""}
              </span>
              <button
                className="link-button"
                onClick={() => toggle(c.column)}
                aria-label={`${isKept ? "Remove" : "Keep"} column ${c.column}`}
              >
                {isKept ? "Remove" : "Keep"}
              </button>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

/** The address after "#", kept in sync so the browser's Back button works. */
function useHash(): string {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const update = () => setHash(window.location.hash);
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  return hash;
}

/** The app's title row: the title and a link to the docs, or on the docs a way back. */
function PageHeader({ onDocs }: { onDocs: boolean }) {
  return (
    <header className="page-header">
      {onDocs ? (
        <a href="#/">← Back to cleaning</a>
      ) : (
        <>
          <h1>Data Cleaner</h1>
          <a href={DOCS_HASH}>How cleaning works</a>
        </>
      )}
    </header>
  );
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function SampleTable({ rows }: { rows: Record<string, unknown>[] }) {
  if (rows.length === 0) return null;
  const cols = Object.keys(rows[0]);
  return (
    <div className="table-wrap">
      <table className="samples">
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {cols.map((c) => (
                <td
                  key={c}
                  className={row[c] === null ? "null" : undefined}
                  title={row[c] === null ? undefined : String(row[c])}
                >
                  {row[c] === null ? "∅" : String(row[c])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function App() {
  const [file, setFile] = useState<File | null>(null);
  const [report, setReport] = useState<AnalyzeResponse | null>(null);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // "#/how-it-works" (or "#/how-it-works/<section>") shows the docs page. Everything else,
  // including the cards' own anchors like "#outliers", shows the cleaner. State lives here,
  // so going to the docs and back keeps the file and every choice.
  const hash = useHash();
  const onDocs = hash === DOCS_HASH || hash.startsWith(`${DOCS_HASH}/`);
  const docsSection = hash.startsWith(`${DOCS_HASH}/`) ? hash.slice(DOCS_HASH.length + 1) : null;
  // Back from the docs starts at the top, not at the docs' scroll position.
  useEffect(() => {
    if (!onDocs) window.scrollTo(0, 0);
  }, [onDocs]);

  // Columns the user added an invalid-values rule for.
  const [userRules, setUserRules] = useState<string[]>([]);
  // Mostly empty columns the user chose to keep. The others are removed.
  const [kept, setKept] = useState<string[]>([]);

  const dropped = useMemo(
    () =>
      new Set(
        (report?.sparse_columns ?? []).map((c) => c.column).filter((c) => !kept.includes(c)),
      ),
    [report, kept],
  );

  // Detected issues plus the user's own rules, which behave just like them. Issues in removed
  // columns are left out; duplicates span every column, so they stay.
  const issues = useMemo(
    () =>
      (report ? [...report.issues, ...userRules.map(userRuleIssue)] : []).filter(
        (i) => i.category === "duplicates" || !i.columns.some((c) => dropped.has(c)),
      ),
    [report, userRules, dropped],
  );

  const steps = useMemo(() => {
    const fixes = buildSteps(issues, choices);
    if (dropped.size === 0) return fixes;
    return [{ op: "drop_columns", columns: [...dropped] } as FixStep, ...fixes];
  }, [issues, choices, dropped]);
  const found = issues.filter((i) => !i.id.startsWith(USER_RULE)).length;

  const groups = useMemo(
    () =>
      CATEGORIES.map((category) => {
        const inGroup = issues.filter((i) => i.category === category.id);
        const count = inGroup.reduce((sum, i) => sum + i.count, 0);
        return { ...category, issues: inGroup, count };
      }),
    [issues],
  );

  // Number columns that could take a rule but don't have one yet.
  const ruleColumns = report
    ? Object.keys(report.numbers).filter(
        (c) => !dropped.has(c) && !issues.some((i) => i.rule && i.columns[0] === c),
      )
    : [];
  // The invalid-values card stays available for adding rules even when nothing was found.
  const showCard = (g: (typeof groups)[number]) =>
    g.issues.length > 0 || (g.id === "invalid" && ruleColumns.length > 0);

  async function onFile(f: File | undefined) {
    if (!f) return;
    setFile(f);
    setReport(null);
    setChoices({});
    setUserRules([]);
    setKept([]);
    setError(null);
    setBusy(true);
    try {
      const result = await analyze(f);
      setReport(result);
      // Default every issue to "leave as is" so nothing changes unless the user chooses.
      const defaults: Record<string, Choice> = {};
      for (const issue of result.issues) defaults[issue.id] = initialChoice(issue);
      setChoices(defaults);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  async function onDownload() {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const blob = await transform(file, steps);
      const base = file.name.replace(/\.[^.]+$/, "");
      download(blob, `${base}_cleaned.csv`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  function setChoice(issueId: string, patch: Partial<Choice>) {
    setChoices((prev) => ({ ...prev, [issueId]: { ...prev[issueId], ...patch } }));
  }

  /** Reset these issues to "leave as is", forgetting typed values and review edits. */
  function clearFixes(issues: Issue[]) {
    setChoices((prev) => {
      const next = { ...prev };
      for (const issue of issues) next[issue.id] = initialChoice(issue);
      return next;
    });
  }

  /** Editing a rule means the user wants it applied, so pick "clear" if nothing is chosen. */
  function setRule(issue: Issue, rule: RuleChoice) {
    const current = choices[issue.id]?.fixId;
    setChoice(issue.id, { rule, ...(current === "leave" ? { fixId: "clear" } : {}) });
  }

  function addRule(column: string) {
    setUserRules((prev) => [...prev, column]);
    setChoice(`${USER_RULE}${column}`, { fixId: "clear", value: "", rule: { min: "", max: "" } });
  }

  function removeRule(column: string) {
    setUserRules((prev) => prev.filter((c) => c !== column));
    setChoices((prev) => {
      const next = { ...prev };
      delete next[`${USER_RULE}${column}`];
      return next;
    });
  }

  /** Editing cut-offs means the user wants them applied, so pick "cap" if nothing is chosen. */
  function setCutoffs(issue: Issue, cutoffs: CutoffChoice) {
    const current = choices[issue.id]?.fixId;
    setChoice(issue.id, { cutoffs, ...(current === "leave" ? { fixId: "cap" } : {}) });
  }

  /** Editing a review means the user wants it applied, so select the standardize fix too. */
  function setReview(issue: Issue, review: ReviewChoice) {
    const standardize = issue.fixes.find((f) => f.step?.op === "standardize_values");
    setChoice(issue.id, { review, ...(standardize ? { fixId: standardize.id } : {}) });
  }

  /** Switch every issue that has a recommendation to it. Others keep their current choice. */
  function applyRecommended(issues: Issue[]) {
    setChoices((prev) => {
      const next = { ...prev };
      for (const issue of issues) {
        const fix = issue.fixes.find((f) => f.recommended);
        if (fix) next[issue.id] = { ...prev[issue.id], fixId: fix.id };
      }
      return next;
    });
  }

  const missingValue = issues.some((issue) => {
    const choice = choices[issue.id];
    const fix = issue.fixes.find((f) => f.id === choice?.fixId);
    return fix?.needs_value && choice.value.trim() === "";
  });

  // Cut-offs that can't be used block the download while their fix is selected.
  const badCutoffs = issues.some((issue) => {
    const choice = choices[issue.id];
    if (!choice || choice.fixId === "leave") return false;
    if (choice.cutoffs && cutoffProblem(choice.cutoffs) !== null) return true;
    if (choice.review && emptyOwnValue(choice.review)) return true;
    return choice.rule ? rangeProblem(choice.rule.min, choice.rule.max, "Limit") !== null : false;
  });

  if (onDocs) {
    return (
      <main>
        <PageHeader onDocs />
        <HowItWorks section={docsSection} />
      </main>
    );
  }

  return (
    <main>
      <PageHeader onDocs={false} />
      <p className="privacy">
        Your file is processed in memory and never stored. Nothing is saved on the server.
      </p>

      <label className="upload">
        <input
          type="file"
          accept=".csv,text/csv"
          onChange={(e) => onFile(e.target.files?.[0])}
        />
        <span>{file ? file.name : "Choose a CSV file"}</span>
      </label>

      {busy && <p className="status">Working…</p>}
      {error && <p className="error">{error}</p>}

      {report && (
        <>
          <p className="summary">
            {report.rows.toLocaleString()} rows ·{" "}
            {plural(report.columns.length - dropped.size, "column")}
            {dropped.size > 0 ? ` (${dropped.size} removed)` : ""} ·{" "}
            {found === 0 ? "no issues found" : `${plural(found, "issue")} found`}
          </p>

          {report.sparse_columns.length > 0 && (
            <SparseNotice
              columns={report.sparse_columns}
              rows={report.rows}
              kept={kept}
              onChange={setKept}
            />
          )}

          <ul className="overview">
            {groups.map((g) => (
              <li key={g.id} className={g.issues.length === 0 ? "clear" : undefined}>
                {showCard(g) ? (
                  <a href={`#${g.id}`}>{g.label}</a>
                ) : (
                  <span>{g.label}</span>
                )}
                <span className="overview-count">
                  {g.issues.length === 0
                    ? "None found"
                    : g.id === "duplicates"
                      ? plural(g.count, g.unit)
                      : `${plural(g.issues.length, "column")} · ${plural(g.count, g.unit)}`}
                </span>
              </li>
            ))}
          </ul>

          {groups
            .filter(showCard)
            .map((g) => {
              const recommendable = g.issues.filter((i) => i.fixes.some((f) => f.recommended));
              return (
                <section key={g.id} id={g.id} className="issue">
                  <h2>
                    {g.label}{" "}
                    {g.count > 0 && <span className="count">{plural(g.count, g.unit)}</span>}
                  </h2>
                  <div className="intro">
                    <p className="hint">{g.hint}</p>
                    <div className="actions">
                      {recommendable.length > 0 && (
                        <button
                          className="link-button"
                          onClick={() => applyRecommended(recommendable)}
                        >
                          Use recommended fixes
                        </button>
                      )}
                      <button
                        className="link-button"
                        onClick={() => {
                          clearFixes(g.issues);
                          if (g.id === "invalid") setUserRules([]);
                        }}
                        disabled={!g.issues.some((i) => choices[i.id]?.fixId !== "leave")}
                        aria-label={`Clear selected fixes for ${g.label}`}
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  {g.issues.length === 0 && (
                    <p className="note">No values break the suggested rules.</p>
                  )}
                  {g.issues.length > 0 && (
                    <div className="table-wrap">
                      <table className="fixes">
                        <colgroup>
                          <col className="col-column" />
                          <col className="col-affected" />
                          <col className="col-fix" />
                        </colgroup>
                        <thead>
                          <tr>
                            <th>{g.id === "duplicates" ? "Rows" : "Column"}</th>
                            <th>Affected</th>
                            <th>Fix</th>
                          </tr>
                        </thead>
                        <tbody>
                          {g.issues.map((issue) => {
                            const choice = choices[issue.id];
                            const selected = issue.fixes.find((f) => f.id === choice?.fixId);
                            return (
                              <Fragment key={issue.id}>
                                <tr>
                                  <td className="column">
                                    <span className="name">
                                      {g.id === "duplicates" ? "All columns" : issue.columns.join(", ")}
                                    </span>
                                    {/* Rows with a value review show the changes there instead. */}
                                    {issue.detail && !issue.review && (
                                      <span className="detail">{issue.detail}</span>
                                    )}
                                  </td>
                                  <td className="affected">
                                    {issue.rule?.source === "user" ? (
                                      <span className="muted">—</span>
                                    ) : (
                                      <>
                                        {issue.count.toLocaleString()}{" "}
                                        <span className="muted">{percent(issue.count, report.rows)}</span>
                                      </>
                                    )}
                                  </td>
                                  <td>
                                    <div className="fix">
                                      <select
                                        aria-label={`Fix for ${issue.title}`}
                                        value={choice?.fixId ?? "leave"}
                                        onChange={(e) => setChoice(issue.id, { fixId: e.target.value })}
                                      >
                                        {issue.fixes.map((f) => (
                                          <option key={f.id} value={f.id}>
                                            {f.label}
                                            {f.recommended ? " (recommended)" : ""}
                                          </option>
                                        ))}
                                      </select>
                                      {selected?.needs_value && (
                                        <input
                                          type="text"
                                          aria-label={`Value to fill ${issue.columns[0]} with`}
                                          placeholder="Value to fill with"
                                          value={choice?.value ?? ""}
                                          onChange={(e) => setChoice(issue.id, { value: e.target.value })}
                                        />
                                      )}
                                    </div>
                                  </td>
                                </tr>
                                {issue.rule && choice?.rule && (
                                  <tr className="review-row">
                                    <td colSpan={3}>
                                      <RulePanel
                                        issue={issue}
                                        choice={choice}
                                        summary={report.numbers[issue.columns[0]]}
                                        onChange={(next) => setRule(issue, next)}
                                        onRemove={
                                          issue.rule.source === "user"
                                            ? () => removeRule(issue.columns[0])
                                            : undefined
                                        }
                                      />
                                    </td>
                                  </tr>
                                )}
                                {issue.cutoffs && choice?.cutoffs && (
                                  <tr className="review-row">
                                    <td colSpan={3}>
                                      <CutoffPanel
                                        issue={issue}
                                        info={issue.cutoffs}
                                        choice={choice}
                                        onChange={(next) => setCutoffs(issue, next)}
                                      />
                                    </td>
                                  </tr>
                                )}
                                {issue.review && choice?.review && (
                                  <tr className="review-row">
                                    <td colSpan={3}>
                                      <ReviewPanel
                                        review={issue.review}
                                        choice={choice.review}
                                        onChange={(next) => setReview(issue, next)}
                                      />
                                    </td>
                                  </tr>
                                )}
                              </Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {g.id === "invalid" && ruleColumns.length > 0 && (
                    // A button-sized label with the native column picker laid invisibly over
                    // it: a <select> is always as wide as its longest option.
                    <label className="add-rule">
                      + Add a rule
                      <select
                        aria-label="Add a rule for a column"
                        value=""
                        onChange={(e) => e.target.value && addRule(e.target.value)}
                      >
                        <option value="" disabled>
                          Choose a column
                        </option>
                        {ruleColumns.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                  {g.id === "duplicates" && (
                    <details>
                      <summary>Show example rows</summary>
                      <SampleTable rows={g.issues[0].samples} />
                    </details>
                  )}
                </section>
              );
            })}

          <button onClick={onDownload} disabled={busy || missingValue || badCutoffs}>
            Download cleaned CSV{steps.length > 0 ? ` (${steps.length} fix${steps.length === 1 ? "" : "es"})` : ""}
          </button>
        </>
      )}
    </main>
  );
}
