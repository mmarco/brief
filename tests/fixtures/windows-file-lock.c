#define WIN32_LEAN_AND_MEAN
#include <windows.h>
int wmain(int argc,wchar_t**argv) {
 if(argc!=2)return 64;
 HANDLE file=CreateFileW(argv[1],GENERIC_READ,0,NULL,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,NULL);
 if(file==INVALID_HANDLE_VALUE)return 65;
 DWORD count=0;char release=0;
 if(!WriteFile(GetStdHandle(STD_OUTPUT_HANDLE),"locked\n",7,&count,NULL)||count!=7){CloseHandle(file);return 66;}
 BOOL read=ReadFile(GetStdHandle(STD_INPUT_HANDLE),&release,1,&count,NULL);
 CloseHandle(file);return read&&count==1?0:67;
}
