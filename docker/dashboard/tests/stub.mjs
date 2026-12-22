// The demo Prometheus the page tests share: every probe, job and box number,
// in one of the modes good, trouble, apps or offline.
export const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

const SITES = ['architecture.brignano.io', 'breakeven.brignano.io', 'brignano.io', 'design.brignano.io', 'driftwood.brignano.io', 'guidebook.brignano.io', 'hoststats.brignano.io', 'sites.brignano.io', 'standby.brignano.io'];
const APPS = [['http://grafana:3000/api/health'], ['http://prometheus:9090/-/healthy'], ['http://loki:3100/ready'], ['http://portainer:9000/'], ['http://caddy/health'], ['http://jellyfin:8096/health', 'jellyfin'], ['http://gluetun:9999/', 'gluetun'], ['http://gluetun:8080/', 'qbittorrent'], ['http://sonarr:8989/ping', 'sonarr'], ['http://radarr:7878/ping', 'radarr'], ['http://prowlarr:9696/ping', 'prowlarr'], ['http://cleanuparr:11011/health', 'cleanuparr'], ['http://clipreview:8000/', 'clipreview'], ['http://flaresolverr:8191/health', 'flaresolverr'], ['http://host.docker.internal:8123/manifest.json', 'home-assistant']];
const G = 1e9;
export function answer(q, mode) {
  const now = Date.now() / 1000, row = (metric, v) => ({ metric, value: [now, String(v)] });
  const probes = f => [...SITES.map((s, i) => row({ job: 'blackbox-public', instance: `https://${s}/`, service: s }, f(s, i))), ...APPS.map(([instance, service], i) => row({ job: 'blackbox', instance, ...(service && { service }) }, f(instance, i))), row({ job: 'blackbox-dns-upstream', instance: '1.1.1.1:53', probe: 'upstream' }, f('dns', 0))];
  const job = (n, ago) => row({ __name__: 'homelab_' + n }, ago);
  if (q === 'probe_success') return probes(s => mode === 'offline' ? +!(SITES.includes(s) || s === 'dns') : mode === 'trouble' && /driftwood/.test(s) || mode === 'apps' && /sonarr|caddy/.test(s) ? 0 : 1);
  if (q === 'probe_duration_seconds') return probes((s, i) => /guidebook/.test(s) ? 1.4 : 0.012 + i * 0.017);
  if (q.startsWith('{__name__')) return [job('auto_deploy_timestamp_seconds', now - 200), job('offsite_timestamp_seconds', now - 3 * 3600), job('offsite_success', 1), job('photos_timestamp_seconds', now - 6 * 3600), job('photos_success', 1), job('repo_sync_timestamp_seconds', now - (mode === 'trouble' ? 30 : 3) * 3600), job('repo_sync_success', 1), job('epg_guide_timestamp_seconds', now - 5 * 3600), job('epg_playlist_timestamp_seconds', now - 5 * 3600), job('smart_check_timestamp_seconds', now - 5 * 3600), job('drive_temp_check_timestamp_seconds', now - 900), job('drive_watchdog_timestamp_seconds', now - 120), job('disk_guard_timestamp_seconds', now - 400)];
  if (/^time\(\) - max by/.test(q)) return [row({ instance: 'https://driftwood.brignano.io/' }, 7 * 60)];
  if (/filesystem_size/.test(q)) return [row({ mountpoint: '/' }, 200 * G), row({ mountpoint: '/mnt/media' }, 4000 * G)];
  if (/deriv/.test(q)) return [row({ mountpoint: '/' }, 0), row({ mountpoint: '/mnt/media' }, 90000)];
  if (/filesystem_avail/.test(q)) return [row({ mountpoint: '/' }, 156 * G), row({ mountpoint: '/mnt/media' }, 2760 * G)];
  if (q === 'homelab_media_folder_bytes') return [['/media/movies', 700], ['/media/tv', 410], ['/media/photos', 120]].map(([path, v]) => row({ path }, v * G));
  if (/^topk\(3.*cpu/.test(q)) return [row({ name: 'jellyfin' }, 9), row({ name: 'prometheus' }, 3), row({ name: 'grafana' }, 1.2)];
  if (/^topk\(3/.test(q)) return [row({ name: 'jellyfin' }, 1.1 * G), row({ name: 'home-assistant' }, 0.7 * G)];
  if (/session_state/.test(q)) return [row({ session_id: 'a', state: 'working', device: 'cloud' }, now - 60), row({ session_id: 'b', state: 'waiting', device: 'mac' }, now - 5000)];
  if (/^100 \* \(1 - avg/.test(q)) return [row({}, 11.6)];
  if (/MemTotal/.test(q) && !/Swap/.test(q)) return [row({}, 16.4 * G)];
  if (/MemAvailable/.test(q)) return [row({}, 9.1 * G)];
  if (/hwmon/.test(q)) return [row({}, 54)];
  if (/receive.*5m/.test(q)) return [row({}, 2.4e6)];
  return [row({}, 1)].filter(() => !/last_seen|container_running/.test(q));
}
