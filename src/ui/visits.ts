// Counts visits, so that I know if anybody uses the app. The hits go to GoatCounter, which needs no cookies.
// It allows sending them without its script, so no code of somebody else runs here:
// https://www.goatcounter.com/help/pixel

/** Name of my account on goatcounter.com. Nothing is counted when it is empty. */
const ACCOUNT = 'wingmesh';

/** Counted only here. My work on localhost and copies of the app elsewhere are not its visitors. */
const SITE = 'wingmesh.app';

/** All that is ever counted, with the titles for the page with the numbers. A path of a page starts with a slash. */
const TITLES = {
  '/': 'Opened the app',
  edit: 'Changed the airplane',
  fly: 'Flew it',
  'first-flight': 'Threw it many times',
  tunnel: 'Opened the wind tunnel',
  export: 'Saved or printed an export',
};
export type Action = keyof typeof TITLES;

/** Counts every action once until the page is closed. It never throws, the app works without it. */
export function createCounter(account: string): (action: Action) => void {
  const counted = new Set<Action>();
  return (action) => {
    if (!account || location.hostname !== SITE || navigator.webdriver || counted.has(action)) return;
    counted.add(action);
    const hit = new URLSearchParams({ p: action, t: TITLES[action] });
    if (action === '/') {
      hit.set('s', String(screen.width)); // a phone or a computer
      hit.set('r', document.referrer);
    } else hit.set('e', 'true'); // an event, not a page
    // It has to finish even when the page is being closed. Nobody waits for the answer, and it may be blocked.
    fetch(`https://${account}.goatcounter.com/count?${hit}`, { mode: 'no-cors', credentials: 'omit', keepalive: true }).catch(() => {});
  };
}

export const count = createCounter(ACCOUNT);

/** A browser may load the page before anybody looks at it, or without anybody ever doing so. */
export function countVisit(): void {
  if (document.hidden) document.addEventListener('visibilitychange', () => count('/'), { once: true });
  else count('/');
}
