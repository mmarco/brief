// The shell owns the router blocker and must cancel quit before main tears down IPC.
type Confirm = () => Promise<boolean>;
let active: Confirm | undefined;
export function registerSettingsGuard(confirm: Confirm) {
  active = confirm;
  return () => {
    if (active === confirm) active = undefined;
  };
}
export function settingsGuard() {
  return active;
}
