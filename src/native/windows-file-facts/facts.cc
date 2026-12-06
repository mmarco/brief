#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#define NAPI_VERSION 8
#include <windows.h>
#include <node_api.h>
#include <string>
#include <vector>
#include <utility>
// This binding borrows CRT descriptors; it never closes a Node-owned handle.
// Path probes own only the temporary FILE_READ_ATTRIBUTES handle.
#include <stdio.h>
#define APIS(X) X(napi_get_cb_info) X(napi_get_value_int32) X(napi_get_value_string_utf16) X(napi_create_object) X(napi_set_named_property) X(napi_create_string_utf8) X(napi_create_string_utf16) X(napi_create_uint32) X(napi_create_function) X(napi_throw_error)
#define DECL(n) static decltype(&n) p_##n;
APIS(DECL)
static HANDLE (__cdecl *osHandle)(int);
static INIT_ONCE once=INIT_ONCE_STATIC_INIT;
static BOOL CALLBACK load(PINIT_ONCE, PVOID, PVOID*) {
 HMODULE host=GetModuleHandleW(NULL);
 #define RESOLVE(n) p_##n=reinterpret_cast<decltype(p_##n)>(GetProcAddress(host,#n)); if(!p_##n)return FALSE;
 APIS(RESOLVE)
 osHandle=reinterpret_cast<decltype(osHandle)>(GetProcAddress(host,"uv_get_osfhandle"));
 return osHandle!=NULL;
}
static napi_value fail(napi_env e,const char* code="file-unverified") {p_napi_throw_error(e,code,"Windows file handle facts could not be verified");return nullptr;}
static bool stringField(napi_env e,napi_value o,const char* k,const char* text){napi_value v;return p_napi_create_string_utf8(e,text,NAPI_AUTO_LENGTH,&v)==napi_ok&&p_napi_set_named_property(e,o,k,v)==napi_ok;}
static bool wideField(napi_env e,napi_value o,const char* k,const std::wstring& text){napi_value v;return p_napi_create_string_utf16(e,reinterpret_cast<const char16_t*>(text.data()),text.size(),&v)==napi_ok&&p_napi_set_named_property(e,o,k,v)==napi_ok;}
static napi_value facts(napi_env e,HANDLE h) {
 FILE_ID_INFO id;FILE_ATTRIBUTE_TAG_INFO tag;
 if(!GetFileInformationByHandleEx(h,FileIdInfo,&id,sizeof(id))||!GetFileInformationByHandleEx(h,FileAttributeTagInfo,&tag,sizeof(tag)))return fail(e);
 DWORD count=GetFinalPathNameByHandleW(h,NULL,0,FILE_NAME_NORMALIZED|VOLUME_NAME_DOS);
 if(!count||count>32768)return fail(e);
 std::vector<wchar_t> buffer(count+1);DWORD actual=GetFinalPathNameByHandleW(h,buffer.data(),static_cast<DWORD>(buffer.size()),FILE_NAME_NORMALIZED|VOLUME_NAME_DOS);
 if(!actual||actual>=buffer.size())return fail(e);
 char volume[32],file[33];sprintf_s(volume,"%llu",id.VolumeSerialNumber);
 for(int i=0;i<16;++i)sprintf_s(file+2*i,3,"%02x",id.FileId.Identifier[i]);
 napi_value o,attrs;if(p_napi_create_object(e,&o)!=napi_ok)return fail(e);
 if(!stringField(e,o,"volume",volume)||!stringField(e,o,"file",file)||!wideField(e,o,"finalPath",std::wstring(buffer.data(),actual))||p_napi_create_uint32(e,tag.FileAttributes,&attrs)!=napi_ok||p_napi_set_named_property(e,o,"attributes",attrs)!=napi_ok)return fail(e);
 return o;
}
static napi_value inspectFd(napi_env e,napi_callback_info info) {
 try {
 size_t argc=1;napi_value arg;int32_t fd;
 if(p_napi_get_cb_info(e,info,&argc,&arg,NULL,NULL)!=napi_ok||argc!=1||p_napi_get_value_int32(e,arg,&fd)!=napi_ok||fd<0)return fail(e);
 HANDLE h=osHandle(fd);if(h==INVALID_HANDLE_VALUE||h==NULL)return fail(e);
 return facts(e,h);
 }catch(...){return fail(e);}
}
struct OwnedHandle { HANDLE value; ~OwnedHandle(){if(value!=INVALID_HANDLE_VALUE)CloseHandle(value);} };
static napi_value inspectPath(napi_env e,napi_callback_info info) {
 try{
 size_t argc=1,length=0;napi_value arg;
 if(p_napi_get_cb_info(e,info,&argc,&arg,NULL,NULL)!=napi_ok||argc!=1||p_napi_get_value_string_utf16(e,arg,NULL,0,&length)!=napi_ok||!length||length>32760)return fail(e);
 std::vector<char16_t> text(length+1);
 if(p_napi_get_value_string_utf16(e,arg,text.data(),text.size(),&length)!=napi_ok)return fail(e);
 for(size_t i=0;i<length;i++)if(!text[i])return fail(e);
 const wchar_t* path=reinterpret_cast<wchar_t*>(text.data());
 HANDLE h=CreateFileW(path,FILE_READ_ATTRIBUTES,FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE,NULL,OPEN_EXISTING,FILE_FLAG_OPEN_REPARSE_POINT|FILE_FLAG_BACKUP_SEMANTICS,NULL);
 if(h==INVALID_HANDLE_VALUE)return fail(e);
 OwnedHandle owned{h};
 napi_value o=facts(e,h);if(o==nullptr)return nullptr;
 DWORD count=GetLongPathNameW(path,NULL,0);if(!count||count>32768)return fail(e);
 std::vector<wchar_t> longPath(count+1);DWORD n=GetLongPathNameW(path,longPath.data(),static_cast<DWORD>(longPath.size()));
 if(!n||n>=longPath.size()||!wideField(e,o,"requestedPath",std::wstring(longPath.data(),n)))return fail(e);
 return o;
 }catch(...){return fail(e);}
}
extern "C" __declspec(dllexport) int32_t node_api_module_get_api_version_v1(void){return 8;}
extern "C" __declspec(dllexport) napi_value napi_register_module_v1(napi_env e,napi_value exports){
 if(!InitOnceExecuteOnce(&once,load,NULL,NULL))return p_napi_throw_error?fail(e):nullptr;
 for(auto pair:{std::pair<const char*,napi_callback>{"inspectFd",inspectFd},{"inspectPath",inspectPath}}){napi_value fn;if(p_napi_create_function(e,pair.first,NAPI_AUTO_LENGTH,pair.second,NULL,&fn)!=napi_ok||p_napi_set_named_property(e,exports,pair.first,fn)!=napi_ok)return fail(e);}
 return exports;
}
