/**
 * "How cleaning works": what each check looks for, what each fix does, and how missing values
 * are imputed, for the analysts using the app.
 *
 * Every number here mirrors a constant in the backend. Change them together:
 *   values.py        MOSTLY_NUMERIC (0.8), MAX_DISTINCT_SHARE (0.5), MAX_ORDINAL_SPAN (10),
 *                    MIN_VALUES_FOR_SHAPE (20), MAX_NORMAL_SKEW (0.5), MAX_NORMAL_KURTOSIS (1),
 *                    MIN_VALUES_FOR_OUTLIERS (8), IQR_FACTOR (1.5), ID_NAME, LEADING_ZERO_SHARE
 *   placeholders.py  ALWAYS, IN_NUMBER_COLUMNS
 *   config.py        DROP_COLUMN_MISSING_SHARE (0.5)
 *   categories.py    MAX_REVIEW_VALUES (100), MAX_ACRONYM_LETTERS (4), typo allowances
 *   rules.py         NAME_RULES, MIN_VALUES_FOR_SIGN_RULE (20), MAX_NEGATIVE_SHARE (0.01),
 *                    SHARE_SCALE (0.9)
 *   detectors/outliers.py  DEFAULT_PERCENTILES (1, 99), MIN_VALUES_FOR_PERCENTILES (100)
 *   models.py        STEP_ORDER
 *   transform.py     _fill_nulls (2 decimals, the column's number style)
 */
import { useEffect, type ReactNode } from "react";

export const DOCS_HASH = "#/how-it-works";

const SECTIONS: { id: string; title: string }[] = [
  { id: "your-file", title: "What happens to your file" },
  { id: "order", title: "The order fixes run in" },
  { id: "empty-columns", title: "Mostly empty columns" },
  { id: "missing-values", title: "Missing values and how they're filled" },
  { id: "inconsistent", title: "Inconsistent data" },
  { id: "invalid", title: "Invalid values" },
  { id: "outliers", title: "Outliers" },
  { id: "type-mismatch", title: "Data type mismatch" },
  { id: "duplicates", title: "Duplicate rows" },
];

function scrollToSection(id: string | null) {
  const el = id ? document.getElementById(`how-${id}`) : null;
  if (el) el.scrollIntoView();
  else window.scrollTo(0, 0);
}

function Section({ id, children }: { id: string; children: ReactNode }) {
  const title = SECTIONS.find((s) => s.id === id)?.title ?? id;
  return (
    <section id={`how-${id}`}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** `section` is the part of the address after "#/how-it-works/", if any. */
export default function HowItWorks({ section }: { section: string | null }) {
  useEffect(() => scrollToSection(section), [section]);

  return (
    <article className="doc">
      <h1>How cleaning works</h1>
      <p className="lede">
        What Data Cleaner checks, what each fix does, and how it recommends filling missing
        values. Nothing is applied until you choose it.
      </p>

      <nav aria-label="Contents">
        <ol className="toc">
          {SECTIONS.map((s) => (
            <li key={s.id}>
              <a href={`${DOCS_HASH}/${s.id}`} onClick={() => scrollToSection(s.id)}>
                {s.title}
              </a>
            </li>
          ))}
        </ol>
      </nav>

      <Section id="your-file">
        <p>
          Your file is processed in memory and never stored. Every cell is read as text, so
          nothing is reinterpreted on the way in: leading zeros (<code>00123</code>), number
          formatting, the delimiter, the text encoding, line endings and even blank or repeated
          headers are all written back exactly as they were.
        </p>
        <p>
          If you leave every issue as is, the download is identical to your upload. The one
          exception is <a href={`${DOCS_HASH}/empty-columns`}>mostly empty columns</a>, which are
          removed unless you keep them.
        </p>
      </Section>

      <Section id="order">
        <p>
          Fixes always run in the same order, whatever order you picked them in, so each one
          works on data the earlier ones have already cleaned:
        </p>
        <ol>
          <li>Remove mostly empty columns, so nothing else spends time on them.</li>
          <li>Standardize text (case, spacing, merged spellings).</li>
          <li>Clear or drop stray text in number columns.</li>
          <li>Clear or drop invalid values.</li>
          <li>Cap or drop outliers.</li>
          <li>
            Fill missing values. This comes after the value fixes so an outlier or a negative
            age can't skew a mean, and cells cleared by earlier fixes are filled too.
          </li>
          <li>Turn placeholders like "N/A" into empty cells.</li>
          <li>Drop rows that still have missing values.</li>
          <li>
            Drop duplicate rows, last, so rows that became identical after earlier fixes are
            caught.
          </li>
        </ol>
      </Section>

      <Section id="empty-columns">
        <p>
          Columns where at least half the cells are empty are removed by default. Placeholders
          like "N/A" count as empty. Often these are blank columns created by trailing commas,
          which show up with names like <code>Unnamed: 12</code>.
        </p>
        <p>
          A card at the top of the results says how many columns are being removed. Open it to
          see each one, how empty it is and whether its header was blank, and to keep any you
          need. Named columns are listed first, then unnamed ones, least empty first. If every
          column would qualify, none is removed.
        </p>
      </Section>

      <Section id="missing-values">
        <h3>What counts as missing</h3>
        <p>
          Empty cells, cells holding only spaces, and text that stands for a missing value.
          Matching ignores capitals and surrounding spaces.
        </p>
        <Table
          head={["Text", "Counts as missing"]}
          rows={[
            [
              <>
                <code>NULL</code>, <code>(null)</code>, <code>N/A</code>, <code>#N/A</code>,{" "}
                <code>&lt;NA&gt;</code>, <code>n.a.</code>
              </>,
              "In every column",
            ],
            [
              <>
                <code>NA</code>, <code>NaN</code>, <code>missing</code>, <code>unknown</code>,{" "}
                <code>?</code>, <code>not available</code>
              </>,
              "Only in number columns. Elsewhere NA can be Namibia's country code, and Nan a name.",
            ],
            [
              <>
                <code>None</code>, <code>nil</code>, <code>-</code>
              </>,
              "Never: they often mean zero (\"children: none\"). In a number column they're flagged as a data type mismatch for you to decide.",
            ],
          ]}
        />
        <p>
          Placeholders you don't fix are written back unchanged. Filling or dropping covers them
          like empty cells.
        </p>

        <h3>The recommended fill</h3>
        <p>
          Each column with missing values gets one recommended fill, with the reason shown under
          its name. It depends on what the column holds:
        </p>
        <Table
          head={["The column holds", "Example", "Recommended"]}
          rows={[
            [
              "Roughly normal numbers: nearly symmetric (|skewness| ≤ 0.5) with bell-curve tails (|excess kurtosis| ≤ 1), judged from at least 20 values",
              "Heights",
              <strong>Mean</strong>,
            ],
            [
              "Other numbers: skewed, heavy- or light-tailed, or fewer than 20 values to judge by",
              "Incomes",
              <strong>Median</strong>,
            ],
            [
              "A scale: whole numbers spanning 10 steps or fewer that repeat. 7, 7.0 and 7.00 are the same value.",
              "Satisfaction 1–10, 0/1 flags",
              <strong>Mode</strong>,
            ],
            [
              "Text categories that repeat (at most half the values distinct)",
              "City, plan tier",
              <strong>Mode</strong>,
            ],
            [
              "Values that rarely repeat",
              "IDs, free-text notes",
              <>
                <strong>Leave as is</strong>, or make placeholders empty if it has any
              </>,
            ],
          ]}
        />
        <p>
          The mean is the typical value of a bell curve, but a few large values pull it away from
          most of the data, so skewed columns get the median. The test is deliberately strict:
          using the median on normal data costs little, since the two are close, while using the
          mean on skewed data is the mistake worth avoiding. On a scale or a category, an average
          like 6.4 or "half Accra" means nothing, so the most common value is used.
        </p>

        <h3>How filled values are written</h3>
        <ul>
          <li>
            <strong>Mean and median</strong> use the column's numbers, ignoring stray text, and
            are rounded to 2 decimals in the column's own style: a column of whole numbers gets
            "40", not "40.0".
          </li>
          <li>
            <strong>Mode</strong> compares numbers as numbers, so "7", "7.0" and "7.00" count as
            one value.
          </li>
          <li>
            <strong>A value you choose</strong> is written exactly as typed, so "007" stays
            "007". In a number column it must be a number.
          </li>
          <li>
            <strong>Drop rows</strong> removes every row with a missing value in that column.
          </li>
          <li>
            <strong>Make placeholders empty</strong> turns "N/A", "NULL" and the like into truly
            empty cells.
          </li>
        </ul>
      </Section>

      <Section id="inconsistent">
        <p>
          Values that differ only in capitals or spacing ("Accra", "accra", " ACCRA") are always
          treated as one. How they're written depends on the column:
        </p>
        <ul>
          <li>
            <strong>Categories</strong> (repeating text, at most 100 distinct values) get a
            review. The whole column is written in its most common style (Title Case, UPPERCASE
            or lowercase), and you can pick another. Deliberate mixed case like "eBay" or
            "McDonald" is never changed, and short all-caps words of up to 4 letters ("NYC",
            "USA") stay capitalised in Title Case.
          </li>
          <li>
            <strong>Names, free text, or columns with over 100 values</strong> just use each
            value's most common spelling, since a "typo" there is usually a different person.
          </li>
        </ul>
        <p>In a review, near-duplicates are suggested as merges, rare spellings into common ones:</p>
        <ul>
          <li>Same letters, different punctuation: "N.Y.C." and "NYC".</li>
          <li>
            Typos: one wrong letter in words of 5 to 8 letters, two from 9 letters. In 4-letter
            words only two swapped letters count ("Yrok"), since one changed letter there is
            usually a different word ("Gold", "Bold"); shorter words never match. Values with
            different numbers ("Room 101", "Room 102") never match.
          </li>
        </ul>
        <p>
          You can accept or change any merge, merge any value into another, or choose "My own
          value…" to type how a value (and anything merged into it) should be written.
        </p>
      </Section>

      <Section id="invalid">
        <p>
          An <strong>outlier</strong> is unusual but possible, like an income of 2,500,000. An{" "}
          <strong>invalid value</strong> breaks a rule, like an age of −4 or a month of 13. They
          need different fixes: capping −4 to 0 would invent an age, so invalid values are cleared
          or their rows dropped. Cleared cells become missing values you can then fill.
        </p>
        <p>Rules are suggested from the column's name:</p>
        <Table
          head={["Column name contains", "Allowed"]}
          rows={[
            ["age", "0 to 120 (not age_days and other durations)"],
            ["percent, pct", "0 to 100, or 0 to 1 if nearly all values are within 0–1"],
            ["month", "1 to 12"],
            ["day", "1 to 31 (not weekday or day_of_year)"],
            ["hour / minute", "0 to 23 / 0 to 59"],
            ["latitude / longitude", "−90 to 90 / −180 to 180"],
            ["year", "1900 to next year"],
            [
              "price, cost, quantity, count, salary, weight, height, distance…",
              "Not negative (not price_change, profit, balance and other changes)",
            ],
          ]}
        />
        <p>
          A rule is also suggested from the data itself: if at least 20 numbers are present and 1%
          or fewer are negative, the negatives look like sign errors. IDs and codes never get
          rules. Every rule can be edited, since it depends on your use (an age of 4 is fine in a
          census, not in a customer list), and "Add a rule" sets a range on any number column.
        </p>
      </Section>

      <Section id="outliers">
        <p>
          A number is an outlier when it's far outside the column's usual range, using Tukey's
          rule: more than 1.5 times the interquartile range below the 25th percentile or above
          the 75th. The range is then narrowed to the most extreme values actually in the data,
          so it's always made of real values. A column needs at least 8 numbers to judge.
        </p>
        <p>Some columns are never checked, because an "outlying" value there isn't an error:</p>
        <ul>
          <li>
            IDs, keys and codes: names like <code>customer_id</code> or <code>zip</code>, values
            with leading zeros, or unique, nearly sequential numbers.
          </li>
          <li>Scales like ratings 1–10 or 0/1 flags.</li>
          <li>Values that break a rule are reported as invalid instead, and left out here.</li>
        </ul>
        <p>You choose the cut-offs:</p>
        <ul>
          <li>
            <strong>The usual range</strong>, the default.
          </li>
          <li>
            <strong>Percentiles</strong>, with the 1st and 99th suggested. Offered from 100
            values, since with fewer the 1st percentile is just the smallest value.
          </li>
          <li>
            <strong>Your own values</strong>, either side optional.
          </li>
        </ul>
        <p>
          Then <strong>cap</strong> (winsorize) values beyond the cut-offs to the cut-off itself,
          written as it appears in the column, or <strong>drop</strong> their rows. The number of
          rows affected is shown as you type. It's an estimate, but close.
        </p>
      </Section>

      <Section id="type-mismatch">
        <p>
          When at least 80% of a column's values are numbers, the rest is stray text, like
          "twenty" among ages. You can clear those cells, which makes them missing values you can
          fill, or drop their rows. Placeholders like "N/A" aren't counted here: they're missing
          values.
        </p>
      </Section>

      <Section id="duplicates">
        <p>
          Rows that exactly repeat another row. The count is the extra copies a fix would remove;
          you choose whether the first or the last copy is kept. Duplicates are checked last, so rows that become identical
          after other fixes (such as "Accra" and "accra" being standardized) are caught too.
        </p>
      </Section>
    </article>
  );
}
