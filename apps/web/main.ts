import '@fontsource-variable/space-grotesk/index.css';
import './style.css';
import { draw } from './art';
draw(document.querySelector('canvas')!);
const dialog = document.querySelector('dialog')!;
document.querySelector('#privacy')!.addEventListener('click', () => dialog.showModal());
const form = document.querySelector('main form') as HTMLFormElement;
const button = form.querySelector('button')!;
const status = document.querySelector('#status')!;
const key = import.meta.env.VITE_TURNSTILE_SITE_KEY;
const api = import.meta.env.VITE_WORKER_URL;
const errors: Record<string, string> = {
    busy: 'Too many attempts. Wait a minute and try again.',
    offline: 'Joining is temporarily paused. Please try again shortly.',
    verify: 'Verification expired. Please try again.',
};
function message(text: string, retry = false) {
    status.textContent = text;
    if (retry) {
        const link = document.createElement('a');
        link.href = location.pathname;
        link.textContent = 'Try again';
        status.appendChild(document.createTextNode(' '));
        status.appendChild(link);
    }
}
function init() {
    const error = new URLSearchParams(location.search).get('error');
    if (error && Object.hasOwn(errors, error)) {
        message(errors[error], true);
        return;
    }
    if (!key || !/^https:\/\/[a-z0-9.-]+\/?$/.test(api)) {
        message('Joining is currently offline. Email the committee for an invitation.');
        return;
    }
    form.action = new URL('/join', api).href;
    form.hidden = false;
    message('Checking your browser to keep spam out.');
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    const fail = () => {
        button.disabled = true;
        message('The browser check could not finish.', true);
    };
    const timer = setTimeout(fail, 20000);
    script.onerror = fail;
    script.onload = () => {
        clearTimeout(timer);
        const widget = (window as any).turnstile;
        if (!widget) {
            fail();
            return;
        }
        widget.render('#verify', {
            sitekey: key,
            action: 'join',
            appearance: 'interaction-only',
            size: 'flexible',
            callback: () => {
                button.disabled = false;
                message('Opens WhatsApp on your device.');
            },
            'error-callback': fail,
            'timeout-callback': fail,
            'expired-callback': () => {
                button.disabled = true;
                message('Refreshing verification…');
                widget.reset();
            },
        });
    };
    form.onsubmit = (e) => {
        if (button.disabled) {
            e.preventDefault();
            return;
        }
        button.disabled = true;
        message('Opening WhatsApp…');
    };
    window.addEventListener('pageshow', (e) => {
        if (e.persisted) location.reload();
    });
    document.head.appendChild(script);
}
init();
