/** The injected clock of the browser session. It lives in shared code, so the collectors' pacing uses it too. */
export { sleep, systemClock, type Clock } from '../../shared/node/browser-session/clock';
