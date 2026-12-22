import type { Origin, Session } from '../api';
import { ORIGIN_LABEL, ago, compact, status, tildify, usd, when } from '../util';
import { InfoTip } from './InfoTip';
import { Clip } from './Clip';
import { useOrbit } from '../ctx';

export function Dot({ s }: { s: Session }) {
  const st = status(s);
  return <span className={`dot ${st}`} title={st === 'busy' ? 'Working' : st === 'idle' ? 'Waiting for you' : 'Ended'} />;
}

export function OriginTag({ o, machine }: { o: Origin; machine?: string }) {
  return <>{machine && <span className="otag o-remote" title={`On ${machine}, over ssh`}>{machine}</span>}<span className={`otag o-${o}`}>{ORIGIN_LABEL[o]}</span></>;
}

/** 30-day activity bars. Height = prompts that day, last bar = today. */
export function Spark({ activity, live, h = 26 }: { activity: number[]; live?: number; h?: number }) {
  const max = Math.max(1, ...activity);
  return (
    <div className="spark" style={{ height: h }} aria-hidden>
      {activity.map((v, i) => (
        <i key={i} style={{ height: v ? `${18 + 82 * Math.sqrt(v / max)}%` : undefined }} className={v ? (live && i === activity.length - 1 ? 'live' : 'on') : ''} />
      ))}
    </div>
  );
}

/** Hover card content shared by every ⓘ on a session. */
export function SessionTip({ s }: { s: Session }) {
  const { home, data } = useOrbit();
  const headline = (x: Session) => data.headlines?.[x.key];
  return (
    <>
      <h4>{s.displayTitle.length > 140 ? s.displayTitle.slice(0, 140) + '…' : s.displayTitle}</h4>
      <p className="mono dim">{tildify(s.cwd, home)}</p>
      <dl className="tipfacts">
        <dt>Started</dt><dd>{when(s.startedAt)}</dd>
        <dt>Last active</dt><dd>{when(s.lastActiveAt)} · {ago(s.lastActiveAt)}</dd>
        <dt>From</dt><dd>{ORIGIN_LABEL[s.origin]}{s.machine ? ` on ${s.machine}` : ''}{s.live ? ` · pid ${s.live.pid}` : ''}</dd>
        {s.model && <><dt>Model</dt><dd>{s.model.replace(/^claude-/, '')}</dd></>}
        {s.gitBranch && <><dt>Branch</dt><dd>{s.gitBranch}</dd></>}
        {s.tokens && <><dt>Tokens</dt><dd>{compact(s.tokens.input + s.tokens.cacheRead + s.tokens.cacheWrite)} in · {compact(s.tokens.output)} out</dd></>}
        {s.costUSD != null && <><dt>Cost</dt><dd>{usd(s.costUSD)}</dd></>}
        <dt>Resume</dt><dd>{s.resumable ? (s.archive?.state === 'only' ? 'Yes, from Orbit\'s archive' : 'Yes') : s.origin === 'desktop' ? 'In Desktop app' : s.origin === 'codex' ? 'In Codex' : s.origin === 'chatgpt' ? 'In ChatGPT' : 'Transcript deleted'}</dd>
      </dl>
      {headline(s) && <p className="tiphl">✦ {headline(s)}</p>}
      {s.firstPrompt && <p className="tipq">“{s.firstPrompt.slice(0, 240)}{s.firstPrompt.length > 240 ? '…' : ''}”</p>}
    </>
  );
}

/** Card used for live + pick-up sessions on the board. */
export function SessionCard({ s, variant = 'normal' }: { s: Session; variant?: 'live' | 'normal' }) {
  const o = useOrbit();
  const st = status(s);
  const folder = s.cwd ? tildify(s.cwd, o.home).split(/[\\/]/).filter(Boolean).slice(-2).join('/') : 'No folder';
  return (
    <article className={`scard ${variant} ${st}`} onClick={() => o.openSession(s)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && o.openSession(s)}>
      <header>
        <Dot s={s} />
        <span className="scard-state">{st === 'busy' ? `Working · ${ago(s.live!.updatedAt || s.lastActiveAt)}` : st === 'idle' ? 'Waiting for you' : ago(s.lastActiveAt)}</span>
        <OriginTag o={s.origin} machine={s.machine} />
        <span className="grow" />
        <span onClick={(e) => e.stopPropagation()}><InfoTip onOpen={() => o.openSession(s)}><SessionTip s={s} /></InfoTip></span>
      </header>
      <Clip as="h3" className="scard-title" text={s.displayTitle} lines={2} />
      <Clip className="scard-folder mono" text={folder} />
      {o.data.headlines?.[s.key] ? <Clip className="scard-last scard-hl" text={`✦ ${o.data.headlines[s.key]}`} lines={variant === 'live' ? 2 : 1} />
        : s.lastPrompt && s.lastPrompt !== s.displayTitle && <Clip className="scard-last" text={`Last: ${s.lastPrompt}`} lines={variant === 'live' ? 2 : 1} />}
      <footer onClick={(e) => e.stopPropagation()}>
        {s.resumable && !s.live && <button className="primary small" disabled={!o.canTerm} onClick={() => o.resume(s)}>Resume</button>}
        {s.live && s.cwdExists && <button className="small" disabled={!o.canTerm} onClick={() => o.shellHere(s.cwd)}>Shell in folder</button>}
        <button className="small ghost" onClick={() => o.openSession(s)}>Open</button>
        <span className="grow" />
        {s.costUSD ? <span className="meta">{usd(s.costUSD)}</span> : null}
        {(s.prompts || s.userTurns) ? <span className="meta">{s.prompts || s.userTurns} prompts</span> : null}
      </footer>
    </article>
  );
}
