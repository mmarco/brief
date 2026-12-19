// A module worker of the web client. It keeps its own reference to the native fetch at module start.
const nativeFetch = self.fetch;
const HISTORY =
  '/api/chatsvc/emea/v1/users/ME/conversations/19%3Aobserved%40thread.v2/messages?view=x&pageSize=20&startTime=1';
export const ready = true;
setTimeout(() => nativeFetch(HISTORY, { headers: { authorization: 'Bearer worker-secret-4b8e1f' } }), 300);
