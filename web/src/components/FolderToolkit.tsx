import { useEffect, useState } from 'react';
import { api, type Toolkit } from '../api';
import { useOrbit } from '../ctx';

/** One line in a project's view: the MCP servers, skills and hooks this folder adds on top of yours. */
export function FolderToolkit({ cwd }: { cwd: string }) {
  const o = useOrbit();
  const [tk, setTk] = useState<Toolkit | null>(null);
  useEffect(() => { api.toolkit().then(setTk).catch(() => {}); }, [cwd]);
  if (!tk) return null;
  const mcp = tk.mcp.filter((s) => s.project === cwd);
  const skills = tk.skills.filter((s) => s.project === cwd);
  const hooks = tk.hooks.filter((h) => h.project === cwd);
  if (!mcp.length && !skills.length && !hooks.length) return null;
  const names = (xs: { name?: string; event?: string }[]) => [...new Set(xs.map((x) => x.name ?? x.event))].join(', ');
  return (
    <div className="ftk">
      <p className="eyebrow">This folder adds</p>
      <dl>
        {mcp.length > 0 && <><dt>MCP servers</dt><dd className="mono">{names(mcp)}</dd></>}
        {skills.length > 0 && <><dt>Skills</dt><dd className="mono">{names(skills)}</dd></>}
        {hooks.length > 0 && <><dt>Hooks</dt><dd className="mono">{names(hooks)}</dd></>}
      </dl>
      <button className="linkish" onClick={() => o.openSettings('tools')}>Everything Claude can use →</button>
    </div>
  );
}
