// macOS's sign-in sheet (ASWebAuthenticationSession) for Brief's main process
// (slack-sign-in-macos-sheet, D1). One session at a time: start() opens it on
// a URL and resolves with the callback URL Slack hands back on the caller's
// scheme, a cancel, or a fixed failure code; cancel() ends it. Nothing here
// knows about Slack, and nothing is logged: the callback URL is a credential.
#import <AppKit/AppKit.h>
#import <AuthenticationServices/AuthenticationServices.h>
#include <napi.h>

#include <string>

@interface BriefWebAuthAnchor : NSObject <ASWebAuthenticationPresentationContextProviding>
@property(nonatomic, weak) NSWindow *window;
@end

@implementation BriefWebAuthAnchor
- (ASPresentationAnchor)presentationAnchorForWebAuthenticationSession:(ASWebAuthenticationSession *)session {
  if (self.window) return self.window;
  if (NSApp.keyWindow) return NSApp.keyWindow;
  if (NSApp.mainWindow) return NSApp.mainWindow;
  return NSApp.windows.firstObject;
}
@end

namespace {

struct Outcome {
  std::string kind;  // callback | cancelled | failed
  std::string url;
  std::string code;
};

// All state lives on the main thread: Electron's main-process JavaScript runs
// there, and completions are hopped onto the main queue before they settle.
ASWebAuthenticationSession *gSession = nil;
BriefWebAuthAnchor *gAnchor = nil;
Napi::ThreadSafeFunction gSettle;
Napi::Promise::Deferred *gDeferred = nullptr;
// Which session is open: a cancelled session's completion still arrives later,
// and must never settle the session start() opened after it.
uint64_t gGeneration = 0;

Napi::Object ToObject(Napi::Env env, const Outcome &o) {
  Napi::Object result = Napi::Object::New(env);
  result.Set("kind", o.kind);
  if (o.kind == "callback") result.Set("url", o.url);
  if (o.kind == "failed") result.Set("code", o.code);
  return result;
}

Napi::Object Failed(Napi::Env env, const char *code) {
  return ToObject(env, Outcome{"failed", "", code});
}

// Settle the open session once, and only from its own generation: a completion
// that arrives after cancel(), or after a newer start(), is a no-op.
void Settle(uint64_t generation, Outcome outcome) {
  if (generation != gGeneration || !gDeferred) return;
  Napi::Promise::Deferred *deferred = gDeferred;
  gDeferred = nullptr;
  gSession = nil;
  gAnchor = nil;
  auto *heap = new Outcome(std::move(outcome));
  napi_status status = gSettle.NonBlockingCall(
      heap, [deferred](Napi::Env env, Napi::Function, Outcome *o) {
        deferred->Resolve(ToObject(env, *o));
        delete deferred;
        delete o;
      });
  if (status != napi_ok) {
    delete heap;
    delete deferred;
  }
  gSettle.Release();
}

Outcome FromCompletion(NSURL *callbackURL, NSError *error) {
  if (callbackURL) return Outcome{"callback", std::string(callbackURL.absoluteString.UTF8String ?: ""), ""};
  if (error && [error.domain isEqualToString:ASWebAuthenticationSessionErrorDomain]) {
    switch (error.code) {
      case ASWebAuthenticationSessionErrorCodeCanceledLogin:
        return Outcome{"cancelled", "", ""};
      case ASWebAuthenticationSessionErrorCodePresentationContextNotProvided:
      case ASWebAuthenticationSessionErrorCodePresentationContextInvalid:
        return Outcome{"failed", "", "presentation"};
      default:
        break;
    }
  }
  return Outcome{"failed", "", "unknown"};
}

// start({ url, callbackScheme, prefersEphemeral, windowHandle? }) -> Promise<result>
Napi::Value Start(const Napi::CallbackInfo &info) {
  Napi::Env env = info.Env();
  auto deferred = Napi::Promise::Deferred::New(env);
  if (info.Length() < 1 || !info[0].IsObject()) {
    deferred.Resolve(Failed(env, "start-refused"));
    return deferred.Promise();
  }
  if (gDeferred) {
    deferred.Resolve(Failed(env, "busy"));
    return deferred.Promise();
  }
  Napi::Object options = info[0].As<Napi::Object>();
  std::string url = options.Get("url").ToString().Utf8Value();
  std::string scheme = options.Get("callbackScheme").ToString().Utf8Value();
  bool ephemeral = options.Get("prefersEphemeral").ToBoolean().Value();
  NSURL *start = [NSURL URLWithString:[NSString stringWithUTF8String:url.c_str()]];
  if (!start || scheme.empty()) {
    deferred.Resolve(Failed(env, "start-refused"));
    return deferred.Promise();
  }

  gAnchor = [BriefWebAuthAnchor new];
  Napi::Value handle = options.Get("windowHandle");
  if (handle.IsBuffer() && handle.As<Napi::Buffer<uint8_t>>().Length() >= sizeof(void *)) {
    void *pointer = *reinterpret_cast<void **>(handle.As<Napi::Buffer<uint8_t>>().Data());
    NSView *view = (__bridge NSView *)pointer;
    gAnchor.window = view.window;
  }

  gSettle = Napi::ThreadSafeFunction::New(env, Napi::Function::New(env, [](const Napi::CallbackInfo &) {}),
                                          "briefWebAuth", 0, 1);
  gDeferred = new Napi::Promise::Deferred(deferred);
  const uint64_t generation = ++gGeneration;
  gSession = [[ASWebAuthenticationSession alloc]
            initWithURL:start
      callbackURLScheme:[NSString stringWithUTF8String:scheme.c_str()]
      completionHandler:^(NSURL *callbackURL, NSError *error) {
        Outcome outcome = FromCompletion(callbackURL, error);
        dispatch_async(dispatch_get_main_queue(), ^{
          Settle(generation, outcome);
        });
      }];
  gSession.presentationContextProvider = gAnchor;
  gSession.prefersEphemeralWebBrowserSession = ephemeral;
  if (![gSession start]) Settle(generation, Outcome{"failed", "", "start-refused"});
  return deferred.Promise();
}

// cancel(): end the open session, if any, and settle it as cancelled.
Napi::Value Cancel(const Napi::CallbackInfo &info) {
  ASWebAuthenticationSession *session = gSession;
  Settle(gGeneration, Outcome{"cancelled", "", ""});
  [session cancel];
  return info.Env().Undefined();
}

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("start", Napi::Function::New(env, Start));
  exports.Set("cancel", Napi::Function::New(env, Cancel));
  return exports;
}

}  // namespace

NODE_API_MODULE(mac_web_auth, Init)
