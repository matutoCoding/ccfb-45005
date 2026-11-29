import { routes } from '../routes';

interface Props {
  route: string;
  gpuInfo: string;
}

export function Nav({ route, gpuInfo }: Props) {
  return (
    <aside className="nav">
      <div className="nav-title">
        <span className="nav-logo">⛩</span>
        <div>
          <div className="nav-name">石窟风化比对</div>
          <div className="nav-sub">点云 · WebGPU</div>
        </div>
      </div>
      <nav className="nav-links">
        {routes.map((r) => (
          <a
            key={r.path}
            href={`#${r.path}`}
            className={`nav-link ${route.startsWith(r.path) ? 'active' : ''}`}
          >
            {r.label}
          </a>
        ))}
      </nav>
      <div className="nav-footer" title={gpuInfo}>{gpuInfo}</div>
    </aside>
  );
}
