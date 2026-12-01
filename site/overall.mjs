// The status the banner reports for the page as a whole. The build writes it
// into summary.json and the page works it out again whenever it refreshes from
// live.json, so both import it from here rather than keeping a copy each:
// two copies that disagreed would change the banner on the first refresh.
//
// A monitor that has never been checked says nothing either way.
export function overall(monitors) {
  const active = monitors.filter((monitor) => monitor.status !== 'none');
  if (active.some((monitor) => monitor.status === 'down')) {
    return active.every((monitor) => monitor.status === 'down') ? 'down' : 'partial';
  }
  if (active.some((monitor) => monitor.status === 'degraded')) return 'degraded';
  return active.length ? 'up' : 'none';
}
