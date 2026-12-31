import { el } from './dom.ts';

const SOURCE = 'https://github.com/Svitek0/wingmesh';
const SUPPORT = 'https://buymeacoffee.com/svitek0';
const EMAIL = 'wingmesh.app@gmail.com';

const link = (label: string, href: string) => el('a', { href, target: '_blank', rel: 'noopener' }, label);

/** Hidden until the user has a file, because only then the app has given them something. */
export const createThanks = (): HTMLElement =>
  el('p', { className: 'thanks', hidden: true }, 'If it helped, ', link('buy me a coffee', SUPPORT), '.');

/** Where the app comes from. Its licence asks for a way to the source code. */
export function createAbout(): HTMLElement {
  return el(
    'p',
    { className: 'about' },
    link('Source code', SOURCE),
    link('Report a problem', `${SOURCE}/issues`),
    link('Privacy', `${SOURCE}#privacy`),
    link('Buy me a coffee', SUPPORT),
    // The address itself, so that it can be copied where no mail program opens.
    el('a', { href: `mailto:${EMAIL}` }, EMAIL),
    el('span', {}, 'Vibecoded with AI.'),
  );
}
