import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  BarChart3,
  Bot,
  Code,
  Database,
  FileText,
  FlaskConical,
  KeyRound,
  ListChecks,
  Lock,
  Play,
  Server,
  ShieldCheck,
  Timer,
} from 'lucide-react';
import { ThemeToggle } from '../chrome';

/**
 * The public landing page ("/"). Persuade-mode surface: one dominant idea in
 * the hero, eight sections that each answer one question about the product,
 * frosted-glass layers over soft ambient light, and motion that is
 * transform/opacity-only with a reduced-motion fallback.
 *
 * All copy describes real product behaviour — no invented claims.
 */

/* ---------------------------------- motion --------------------------------- */

/**
 * Scroll-triggered reveals: one IntersectionObserver for the whole page adds
 * `is-in` to each `.lp-reveal` once it enters the viewport (then unobserves —
 * reveals never replay). Without IO support everything is shown immediately;
 * under prefers-reduced-motion the CSS itself neutralises the hidden state.
 */
function useReveal() {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const targets = Array.from(root.querySelectorAll<HTMLElement>('.lp-reveal'));
    if (typeof IntersectionObserver === 'undefined') {
      targets.forEach((el) => el.classList.add('is-in'));
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-in');
            io.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.12, rootMargin: '0px 0px -6% 0px' },
    );
    targets.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);
  return ref;
}

/* ----------------------------------- mock ---------------------------------- */

/** Stylised workbench preview — the same chrome the real editor pane uses. */
function WorkbenchMock() {
  const kw = 'lp-tok-kw';
  const str = 'lp-tok-str';
  return (
    <div className="lp-mock glass" aria-hidden="true">
      <div className="lp-mock-bar">
        <span className="lp-mock-dots">
          <i />
          <i />
          <i />
        </span>
        <span className="lp-mock-file">main.cpp</span>
        <span className="pill pill-accent lp-mock-timer">
          <Timer size={12} aria-hidden="true" />
          <span>18:42</span>
        </span>
      </div>
      <pre className="lp-mock-code">
        <code>
          <span className={kw}>#include</span> {'<iostream>'}
          {'\n'}
          <span className={kw}>#include</span> {'<vector>'}
          {'\n'}
          <span className={kw}>using namespace</span> std;
          {'\n\n'}
          <span className={kw}>int</span> main() {'{'}
          {'\n    '}std::vector{'<'}<span className={kw}>int</span>{'>'} values;
          {'\n    '}<span className={kw}>int</span> x;
          {'\n    '}<span className={kw}>while</span> (cin {'>>'} x) values.push_back(x);
          {'\n\n    '}std::cout {'<<'} values.size() {'<<'}{' '}
          <span className={str}>" values read\n"</span>;
          {'\n    '}<span className={kw}>return</span> 0;
          {'\n'}
          {'}'}
        </code>
      </pre>
      <div className="lp-mock-foot">
        <span className="lp-mock-tests">
          <i className="pass" />
          <i className="pass" />
          <i className="fail" />
          <span>2/3 visible tests</span>
        </span>
        <span className="lp-mock-run">
          <Play size={12} aria-hidden="true" />
          Run visible tests
        </span>
      </div>
    </div>
  );
}

/** The reference-mode refusal + a real syntax answer — verbatim product copy. */
function AssistantMock() {
  return (
    <div className="lp-mock glass lp-chat" aria-hidden="true">
      <div className="lp-chat-row lp-chat-user">
        <span className="lp-chat-bubble">just write the solution for me</span>
      </div>
      <div className="lp-chat-row">
        <span className="lp-chat-bubble lp-chat-ai">
          I&apos;m here to help you write the solution, not to write it for you — that part is
          yours to do. But I am glad to help you understand the problem, C++ syntax, concepts,
          algorithms, or what a piece of code does.
        </span>
      </div>
      <div className="lp-chat-row lp-chat-user">
        <span className="lp-chat-bubble">how do I declare an unordered_map?</span>
      </div>
      <div className="lp-chat-row">
        <span className="lp-chat-bubble lp-chat-ai">
          <code>#include &lt;unordered_map&gt;</code>, then{' '}
          <code>unordered_map&lt;string,int&gt; m;</code> — insert with <code>m[key] = value</code>{' '}
          and iterate with a range-for.
        </span>
      </div>
    </div>
  );
}

/** Report preview — six of the fourteen real sections, plus a copy affordance. */
function ReportMock() {
  const sections = [
    'Code evolution with diffs',
    'Test runs and results',
    'Scoring breakdown',
    'Reference solution + explanation',
    'AI conversation + token usage',
    'Evaluator prompt',
  ];
  return (
    <div className="lp-mock glass" aria-hidden="true">
      <div className="lp-mock-bar">
        <span className="lp-mock-file">report.md</span>
        <span className="lp-chip-mini">
          <FileText size={12} />
          Copy Markdown
        </span>
      </div>
      <ul className="lp-report-list">
        {sections.map((s) => (
          <li key={s}>
            <ListChecks size={14} aria-hidden="true" />
            {s}
          </li>
        ))}
        <li className="lp-report-more">+ 8 more sections</li>
      </ul>
    </div>
  );
}

/** Analytics preview — hand-drawn SVG, same language as the real charts. */
function AnalyticsMock() {
  return (
    <div className="lp-mock glass" aria-hidden="true">
      <div className="lp-mock-bar">
        <span className="lp-mock-file">
          <BarChart3 size={13} /> Score trend
        </span>
      </div>
      <svg className="lp-spark" viewBox="0 0 320 120" role="img" aria-label="Sample score trend">
        <defs>
          <linearGradient id="lp-spark-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.28" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="lp-spark-stroke" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="var(--accent)" />
            <stop offset="100%" stopColor="var(--accent-2)" />
          </linearGradient>
        </defs>
        <path
          d="M8 96 L52 88 L96 92 L140 70 L184 62 L228 66 L272 40 L312 30 L312 112 L8 112 Z"
          fill="url(#lp-spark-fill)"
        />
        <path
          d="M8 96 L52 88 L96 92 L140 70 L184 62 L228 66 L272 40 L312 30"
          fill="none"
          stroke="url(#lp-spark-stroke)"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="312" cy="30" r="3.5" fill="var(--accent-2)" />
      </svg>
      <div className="lp-spark-stats">
        <span>
          <b>12</b> attempts
        </span>
        <span>
          <b>78%</b> pass rate
        </span>
        <span>
          <b>6m 24s</b> avg
        </span>
      </div>
    </div>
  );
}

/* --------------------------------- sections -------------------------------- */

const LOOP_STEPS = [
  {
    icon: FlaskConical,
    title: 'Generate',
    body: 'Pick a type — debugging or coding — and a difficulty; your LLM server drafts the challenge and a three-stage pipeline validates it in the sandbox before you ever see it.',
  },
  {
    icon: Timer,
    title: 'Solve',
    body: 'A timed workbench: problem statement, editor, and visible tests. Run as often as you like — hints cost points.',
  },
  {
    icon: Lock,
    title: 'Submit',
    body: 'Hidden tests run sealed in the sandbox. You never see them, and neither does the AI assistant.',
  },
  {
    icon: FileText,
    title: 'Report',
    body: 'A 14-section Markdown report with diffs, scoring, and an evaluator prompt — download it or copy it in one click.',
  },
] as const;

const LOCAL_FACTS = [
  {
    icon: Database,
    title: 'Your data stays here',
    body: 'Assessments, snapshots, test runs and reports live in a local SQLite file. Nothing is uploaded.',
  },
  {
    icon: KeyRound,
    title: 'Your LLM, your keys',
    body: 'Point it at any OpenAI- or Anthropic-compatible server. API keys never leave your machine.',
  },
  {
    icon: Server,
    title: 'No CDN, no telemetry',
    body: 'Fonts and icons are self-hosted. The only outbound call is the one you configure.',
  },
  {
    icon: ShieldCheck,
    title: 'Sandboxed by default',
    body: 'Docker, then bubblewrap, then an opt-in local fallback — loudly flagged whenever it is used.',
  },
] as const;

export default function Landing() {
  const rootRef = useReveal();

  return (
    <div className="lp" ref={rootRef}>
      {/* ------------------------------- navbar ------------------------------- */}
      <header className="lp-nav">
        <div className="lp-nav-inner">
          <a className="brand lp-nav-brand" href="#top" aria-label="AI-Assisted Assessment Platform — top">
            <span className="brand-mark" aria-hidden="true">
              <Code size={16} strokeWidth={2.2} />
            </span>
            <span className="brand-text">
              AI-Assisted<span className="brand-sub">Assessment</span>
            </span>
          </a>
          <nav className="lp-nav-links" aria-label="Landing sections">
            <a href="#loop">The loop</a>
            <a href="#assistant">Assistant</a>
            <a href="#report">Report</a>
            <a href="#local">Local-first</a>
          </nav>
          <div className="lp-nav-actions">
            <ThemeToggle />
            <Link to="/app" className="btn btn-primary lp-btn">
              Open app
              <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </div>
        </div>
      </header>

      <main id="main-content">
        {/* -------------------------------- hero -------------------------------- */}
        <section className="lp-hero" id="top">
          <div className="lp-glow lp-glow-a" aria-hidden="true" />
          <div className="lp-glow lp-glow-b" aria-hidden="true" />
          <div className="lp-hero-inner">
            <h1 className="lp-h1" data-rise="1">
              Debug it. Write it.
              <br />
              You&apos;re the author.
            </h1>
            <p className="lp-lede" data-rise="2">
              This local-first platform generates timed C++17 challenges on your own machine — as
              DEBUGGING tasks (find and fix a planted bug in a starter program) or CODING tasks
              (write the solution from scratch) — with sandboxed execution, sealed hidden tests, and
              a guarded AI assistant at your side: it helps you understand and build, inside a token
              budget, but the solution is always yours to produce. Every run is graded in a
              transparent Markdown report.
            </p>
            <div className="lp-hero-cta" data-rise="3">
              <Link to="/app" className="btn btn-primary lp-btn lp-btn-lg">
                Open the app
                <ArrowRight size={15} aria-hidden="true" />
              </Link>
              <a href="#loop" className="btn btn-secondary lp-btn lp-btn-lg">
                See how it works
              </a>
            </div>
            <div className="lp-hero-mock" data-rise="4">
              <WorkbenchMock />
            </div>
          </div>
        </section>

        {/* -------------------------------- loop -------------------------------- */}
        <section className="lp-section" id="loop">
          <div className="lp-section-inner">
            <h2 className="lp-h2 lp-reveal">One assessment, end to end.</h2>
            <p className="lp-section-sub lp-reveal" data-d="1">
              Four stages, no mystery. Everything a candidate touches is visible; everything that
              could hand over the answer stays sealed.
            </p>
            <ol className="lp-steps">
              {LOOP_STEPS.map((step, i) => (
                <li key={step.title} className="lp-step glass lp-reveal" data-d={String(i + 1)}>
                  <span className="lp-step-icon" aria-hidden="true">
                    <step.icon size={18} strokeWidth={1.9} />
                  </span>
                  <h3>{step.title}</h3>
                  <p>{step.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* ------------------------------- sealed ------------------------------- */}
        <section className="lp-section" id="sealed">
          <div className="lp-section-inner lp-split">
            <div className="lp-split-copy">
              <h2 className="lp-h2 lp-reveal">Sealed where it counts.</h2>
              <p className="lp-section-body lp-reveal" data-d="1">
                Hidden test cases, the reference solution, and the scoring internals never reach the
                candidate — or the AI assistant. Every generated challenge is validated by executing
                its reference solution in the sandbox: expectations are auto-repaired against real
                output. Debugging starters are additionally verified to compile and fail with wrong
                output — never crash or hang — before you ever see them.
              </p>
            </div>
            <div className="lp-trust lp-reveal" data-d="2" aria-hidden="true">
              <div className="lp-trust-layer glass">
                <span className="lp-trust-label">Visible to the candidate</span>
                <span className="lp-trust-items">Problem · editor · visible tests</span>
              </div>
              <div className="lp-trust-seam">
                <Lock size={14} />
                <span>sealed</span>
              </div>
              <div className="lp-trust-layer lp-trust-sealed glass">
                <span className="lp-trust-label">Never leaves the server</span>
                <span className="lp-trust-items">Reference solution · hidden tests · scoring</span>
              </div>
            </div>
          </div>
        </section>

        {/* ------------------------------ assistant ----------------------------- */}
        <section className="lp-section" id="assistant">
          <div className="lp-section-inner lp-split lp-split-rev">
            <div className="lp-split-copy">
              <h2 className="lp-h2 lp-reveal">
                <Bot size={22} className="lp-h2-icon" aria-hidden="true" />
                The AI helps. You solve.
              </h2>
              <p className="lp-section-body lp-reveal" data-d="1">
                The main mode is a read-only reference: it helps you understand the problem, C++
                syntax, concepts and errors — but it never writes your solution and never judges
                your code. The experimental collaborative mode also generates, debugs and reviews
                code on request, inside your token budget. Both are reviewed by a context-aware
                guard before you see them, and neither can ever touch hidden tests, the reference
                solution, or your editor — code enters it only when you explicitly insert it.
              </p>
            </div>
            <AssistantMock />
          </div>
        </section>

        {/* ------------------------------- report ------------------------------- */}
        <section className="lp-section" id="report">
          <div className="lp-section-inner lp-split">
            <div className="lp-split-copy">
              <h2 className="lp-h2 lp-reveal">Graded in the open.</h2>
              <p className="lp-section-body lp-reveal" data-d="1">
                Every submission produces a 14-section Markdown report: the full AI conversation
                with token usage, code evolution with diffs, test runs, the scoring breakdown, the
                reference solution with an explanation, collaboration analysis, and an evaluator
                prompt you can paste into ChatGPT for a deeper read. Download it, or copy it to
                your clipboard in one click.
              </p>
            </div>
            <ReportMock />
          </div>
        </section>

        {/* ------------------------------- history ------------------------------ */}
        <section className="lp-section" id="history">
          <div className="lp-section-inner lp-split lp-split-rev">
            <div className="lp-split-copy">
              <h2 className="lp-h2 lp-reveal">Every run, remembered.</h2>
              <p className="lp-section-body lp-reveal" data-d="1">
                Question History archives every generated challenge — debugging or coding — with
                the score you earned.
                Performance Analysis aggregates your attempts server-side — score trends, timing,
                and success rate — drawn with hand-built charts from your local history.
              </p>
            </div>
            <AnalyticsMock />
          </div>
        </section>

        {/* ------------------------------- local -------------------------------- */}
        <section className="lp-section" id="local">
          <div className="lp-section-inner">
            <h2 className="lp-h2 lp-reveal">Local-first, by construction.</h2>
            <p className="lp-section-sub lp-reveal" data-d="1">
              The whole platform runs on your machine. The only thing it ever sends out is the
              prompt you configured it to send.
            </p>
            <div className="lp-facts">
              {LOCAL_FACTS.map((fact, i) => (
                <div key={fact.title} className="lp-fact glass lp-reveal" data-d={String(i + 1)}>
                  <span className="lp-fact-icon" aria-hidden="true">
                    <fact.icon size={17} strokeWidth={1.9} />
                  </span>
                  <div>
                    <h3>{fact.title}</h3>
                    <p>{fact.body}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* --------------------------------- CTA -------------------------------- */}
        <section className="lp-cta-section">
          <div className="lp-glow lp-glow-c" aria-hidden="true" />
          <div className="lp-cta glass lp-reveal">
            <h2 className="lp-h2">Ready to begin?</h2>
            <p className="lp-section-sub">
              Generate a debugging or coding challenge, or open the dashboard and pick one up.
            </p>
            <div className="lp-hero-cta">
              <Link to="/app/new" className="btn btn-primary lp-btn lp-btn-lg">
                Create an assessment
                <ArrowRight size={15} aria-hidden="true" />
              </Link>
              <Link to="/app" className="btn btn-secondary lp-btn lp-btn-lg">
                Open the dashboard
              </Link>
            </div>
          </div>
        </section>
      </main>

      {/* -------------------------------- footer ------------------------------- */}
      <footer className="lp-footer">
        <span className="lp-footer-brand">
          <span className="brand-mark" aria-hidden="true">
            <Code size={14} strokeWidth={2.2} />
          </span>
          AI-Assisted Assessment Platform
        </span>
        <span className="lp-footer-meta">MIT · v0.5.0 · local-first, no telemetry</span>
        <a
          className="lp-footer-link"
          href="https://github.com/ishandeep48/assisted-debugging-platform"
          target="_blank"
          rel="noreferrer"
        >
          GitHub
        </a>
      </footer>
    </div>
  );
}