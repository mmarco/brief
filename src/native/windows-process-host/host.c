#define WIN32_LEAN_AND_MEAN
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <tlhelp32.h>
#include <psapi.h>
#include <errno.h>
#include <limits.h>
#include <wchar.h>
#include <stdlib.h>
#include <stdio.h>

static int failure(const char *stage) {
  fprintf(stderr, "[owned-process] %s win32=%lu\n", stage, GetLastError());
  return 127;
}
static BOOL event_name(const wchar_t *value) {
  return wcslen(value) < 120 && wcsncmp(value, L"Local\\BriefOwned-", 17) == 0;
}
/* Quote each literal argv element using the Microsoft CRT parsing rules. */
static wchar_t *command_line(int argc, wchar_t **argv) {
  size_t capacity = 1;
  for (int i = 0; i < argc; ++i) capacity += 2 * wcslen(argv[i]) + 4;
  if (capacity > 32767) return NULL;
  wchar_t *line = calloc(capacity, sizeof(wchar_t)), *out = line;
  if (!line) return NULL;
  for (int i = 0; i < argc; ++i) {
    if (i) *out++ = L' ';
    *out++ = L'"';
    size_t slashes = 0;
    for (const wchar_t *p = argv[i]; *p; ++p) {
      if (*p == L'\\') { ++slashes; continue; }
      size_t count = *p == L'"' ? 2 * slashes + 1 : slashes;
      while (count--) *out++ = L'\\';
      slashes = 0;
      *out++ = *p;
    }
    slashes *= 2;
    while (slashes--) *out++ = L'\\';
    *out++ = L'"';
  }
  *out = 0;
  return line;
}
static int cancel_event(const wchar_t *name) {
  if (!event_name(name)) return 127;
  HANDLE event = NULL;
  for (int i = 0; i < 200 && !event; ++i) {
    event = OpenEventW(EVENT_MODIFY_STATE, FALSE, name);
    if (!event) Sleep(10);
  }
  if (!event) return failure("cancel-unavailable");
  BOOL ok = SetEvent(event);
  CloseHandle(event);
  return ok ? 0 : failure("cancel-signal");
}
/* Private binary-status channel. It is never inherited by the provider child. */
static HANDLE open_status_pipe(const wchar_t *name, HANDLE parent) {
  const wchar_t *prefix = L"\\\\.\\pipe\\BriefOwned-";
  if (wcslen(name) > 140 || wcsncmp(name, prefix, wcslen(prefix)) != 0) return INVALID_HANDLE_VALUE;
  HANDLE pipe = INVALID_HANDLE_VALUE;
  for (int i = 0; i < 200 && pipe == INVALID_HANDLE_VALUE; ++i) {
    if (WaitForSingleObject(parent, 0) != WAIT_TIMEOUT) break;
    pipe = CreateFileW(name, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (pipe == INVALID_HANDLE_VALUE) { WaitNamedPipeW(name, 10); Sleep(10); }
  }
  return pipe;
}
static BOOL send_status(HANDLE pipe, HANDLE parent, const char *kind, DWORD code) {
  char message[64];
  int length = snprintf(message, sizeof(message), "%s %lu\n", kind, code);
  DWORD sent = 0;
  if (length < 0 || !WriteFile(pipe, message, (DWORD)length, &sent, NULL) || sent != (DWORD)length) return FALSE;
  /* Parent records the status before acknowledging; never race process close against pipe delivery. */
  ULONGLONG end = GetTickCount64() + 10000;
  while (GetTickCount64() < end && WaitForSingleObject(parent, 0) == WAIT_TIMEOUT) {
    DWORD available = 0;
    if (!PeekNamedPipe(pipe, NULL, 0, NULL, &available, NULL)) return FALSE;
    if (available) {
      char ack = 0; DWORD received = 0;
      return ReadFile(pipe, &ack, 1, &received, NULL) && received == 1 && ack == 'A';
    }
    Sleep(5);
  }
  return FALSE;
}

static DWORD native_parent_id(void) {
  DWORD parent = 0;
  HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snapshot == INVALID_HANDLE_VALUE) return 0;
  PROCESSENTRY32W entry = {0}; entry.dwSize = sizeof(entry);
  if (Process32FirstW(snapshot, &entry)) do {
    if (entry.th32ProcessID == GetCurrentProcessId()) { parent = entry.th32ParentProcessID; break; }
  } while (Process32NextW(snapshot, &entry));
  CloseHandle(snapshot); return parent;
}
static BOOL prefixed(const wchar_t *value, const wchar_t *prefix) {
  return wcslen(value) < 120 && wcsncmp(value, prefix, wcslen(prefix)) == 0;
}
static int join_job(const wchar_t *job_name, const wchar_t *started_name, const wchar_t *pid_text) {
  if (!prefixed(job_name, L"Local\\BriefJob-") || !prefixed(started_name, L"Local\\BriefStarted-")) return 127;
  wchar_t *end = NULL; DWORD pid = wcstoul(pid_text, &end, 10);
  if (!pid || !end || *end || pid != native_parent_id()) return 127;
  HANDLE job = OpenJobObjectW(JOB_OBJECT_ASSIGN_PROCESS, FALSE, job_name);
  HANDLE member = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, FALSE, pid);
  HANDLE started = OpenEventW(EVENT_MODIFY_STATE, FALSE, started_name);
  BOOL ok = job && member && started && AssignProcessToJobObject(job, member) &&
    AssignProcessToJobObject(job, GetCurrentProcess()) && SetEvent(started);
  if (member) CloseHandle(member); if (job) CloseHandle(job); if (started) CloseHandle(started);
  return ok ? 0 : failure("join-worker");
}
static int guard_job(const wchar_t *job_name, const wchar_t *cancel_name,
                     const wchar_t *started_name, const wchar_t *pid_text) {
  if (!prefixed(job_name, L"Local\\BriefJob-") || !event_name(cancel_name) ||
      !prefixed(started_name, L"Local\\BriefStarted-")) return 127;
  wchar_t *end = NULL; DWORD pid = wcstoul(pid_text, &end, 10);
  if (!pid || !end || *end || pid != native_parent_id()) return 127;
  HANDLE parent = OpenProcess(SYNCHRONIZE, FALSE, pid);
  HANDLE job = CreateJobObjectW(NULL, job_name);
  if (!job || GetLastError() == ERROR_ALREADY_EXISTS) {
    if (job) CloseHandle(job); if (parent) CloseHandle(parent); return failure("create-worker-job");
  }
  HANDLE cancel = CreateEventW(NULL, TRUE, FALSE, cancel_name);
  HANDLE started = CreateEventW(NULL, TRUE, FALSE, started_name);
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  if (!parent || !cancel || !started ||
      !SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits))) {
    if (parent) CloseHandle(parent); if (cancel) CloseHandle(cancel); if (started) CloseHandle(started);
    CloseHandle(job); return failure("worker-job-limits");
  }
  printf("READY\n"); fflush(stdout);
  BOOL stopping = FALSE, joined = FALSE;
  int code = 0;
  for (;;) {
    HANDLE waits[2] = {parent, cancel};
    DWORD wait = WaitForMultipleObjects(2, waits, FALSE, 20);
    if ((wait == WAIT_OBJECT_0 || wait == WAIT_OBJECT_0 + 1) && !stopping) {
      stopping = TRUE;
      if (!TerminateJobObject(job, 130)) { code = failure("terminate-worker-job"); break; }
    }
    if (!joined && WaitForSingleObject(started, 0) == WAIT_OBJECT_0) joined = TRUE;
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION active = {0};
    if (!QueryInformationJobObject(job, JobObjectBasicAccountingInformation, &active, sizeof(active), NULL)) {
      code = failure("query-worker-job"); break;
    }
    if ((joined || stopping) && active.ActiveProcesses == 0) break;
    if (stopping) Sleep(10);
  }
  CloseHandle(parent); CloseHandle(cancel); CloseHandle(started); CloseHandle(job);
  return code;
}


/* Read-only statistics for bounded, caller-owned roots and their descendants. */
typedef struct { DWORD pid; DWORD parent; } memory_process;
static int compare_pid(const void *left, const void *right) {
  DWORD a = ((const memory_process *)left)->pid, b = ((const memory_process *)right)->pid;
  return a < b ? -1 : a > b ? 1 : 0;
}
static BOOL memory_roots(int argc, wchar_t **argv, DWORD *roots) {
  if (argc < 1 || argc > 64) return FALSE;
  for (int i = 0; i < argc; ++i) {
    if (!*argv[i]) return FALSE;
    for (const wchar_t *p = argv[i]; *p; ++p) if (*p < L'0' || *p > L'9') return FALSE;
    wchar_t *end = NULL; errno = 0;
    unsigned long value = wcstoul(argv[i], &end, 10);
    if (!value || errno == ERANGE || !end || *end) return FALSE;
    roots[i] = (DWORD)value;
  }
  return TRUE;
}
static BOOL memory_snapshot(memory_process *rows, size_t maximum, size_t *count) {
  HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snapshot == INVALID_HANDLE_VALUE) return FALSE;
  PROCESSENTRY32W entry = {0}; entry.dwSize = sizeof(entry);
  BOOL ok = Process32FirstW(snapshot, &entry);
  *count = 0;
  if (ok) do {
    if (*count == maximum) { ok = FALSE; break; }
    rows[(*count)++] = (memory_process){entry.th32ProcessID, entry.th32ParentProcessID};
  } while (Process32NextW(snapshot, &entry));
  DWORD last_error = GetLastError();
  CloseHandle(snapshot);
  return ok && last_error == ERROR_NO_MORE_FILES;
}
/* A repeated chain that never reaches a requested root is unrelated to those roots. */
static int memory_descendant(DWORD cursor, const memory_process *rows, size_t count,
                             const DWORD *roots, int root_count) {
  for (size_t depth = 0; cursor && depth <= count; ++depth) {
    for (int r = 0; r < root_count; ++r) if (cursor == roots[r]) return 1;
    memory_process key = {cursor, 0};
    const memory_process *found = bsearch(&key, rows, count, sizeof(*rows), compare_pid);
    if (!found || found->parent == cursor) return 0;
    cursor = found->parent;
    if (depth == count) return 0;
  }
  return 0;
}
static BOOL memory_working_set(DWORD pid, unsigned long long *bytes) {
  *bytes = 0;
  HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!process) return GetLastError() == ERROR_INVALID_PARAMETER; /* exited after snapshot */
  PROCESS_MEMORY_COUNTERS counters = {0}; counters.cb = sizeof(counters);
  BOOL measured = GetProcessMemoryInfo(process, &counters, sizeof(counters));
  DWORD exit_code = STILL_ACTIVE;
  BOOL exited = GetExitCodeProcess(process, &exit_code) && exit_code != STILL_ACTIVE;
  CloseHandle(process);
  if (!measured && !exited) return FALSE;
  if (measured) *bytes = counters.WorkingSetSize;
  return TRUE;
}
static int sample_memory(int argc, wchar_t **argv) {
  DWORD roots[64];
  if (!memory_roots(argc, argv, roots)) return 127;
  const size_t maximum = 65536;
  memory_process *rows = calloc(maximum, sizeof(*rows));
  if (!rows) return 127;
  size_t count = 0;
  int result = 127;
  unsigned long long total = 0;
  if (!memory_snapshot(rows, maximum, &count)) goto done;
  qsort(rows, count, sizeof(*rows), compare_pid);
  for (size_t i = 0; i < count; ++i) {
    int selected = memory_descendant(rows[i].pid, rows, count, roots, argc);
    if (selected < 0) goto done;
    if (!selected) continue;
    unsigned long long bytes = 0;
    if (!memory_working_set(rows[i].pid, &bytes)) goto done;
    if (ULLONG_MAX - total < bytes) goto done;
    total += bytes;
  }
  printf("%llu\n", total);
  result = 0;
done:
  free(rows);
  return result;
}

/* The job can empty after the earlier liveness probe. Its held root handle is authoritative. */
static DWORD settled_root_code(HANDLE child, BOOL stopping) {
  if (stopping) return 130;
  DWORD code = 127;
  if (WaitForSingleObject(child, INFINITE) != WAIT_OBJECT_0) return 127;
  if (!GetExitCodeProcess(child, &code)) return 127;
  return code;
}

int wmain(int argc, wchar_t **argv) {
  if (argc >= 2 && wcscmp(argv[1], L"--sample-memory") == 0) return sample_memory(argc - 2, argv + 2);
  if (argc == 6 && wcscmp(argv[1], L"--guard") == 0) return guard_job(argv[2], argv[3], argv[4], argv[5]);
  if (argc == 5 && wcscmp(argv[1], L"--join") == 0) return join_job(argv[2], argv[3], argv[4]);
  if (argc == 3 && wcscmp(argv[1], L"--cancel") == 0) return cancel_event(argv[2]);
  if (argc < 5 || !event_name(argv[1])) return 127;
  wchar_t *end = NULL;
  DWORD parent_id = wcstoul(argv[2], &end, 10);
  if (!parent_id || !end || *end) return 127;
  HANDLE parent = OpenProcess(SYNCHRONIZE, FALSE, parent_id);
  if (!parent) return failure("parent-unavailable");
  HANDLE status = open_status_pipe(argv[3], parent);
  if (status == INVALID_HANDLE_VALUE) { CloseHandle(status); CloseHandle(parent); return failure("status-channel"); }
  HANDLE cancel = CreateEventW(NULL, TRUE, FALSE, argv[1]);
  HANDLE job = CreateJobObjectW(NULL, NULL);
  if (!cancel || !job) { CloseHandle(status); CloseHandle(parent); return failure("create-owner"); }
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits))) {
    CloseHandle(job); CloseHandle(cancel); CloseHandle(status); CloseHandle(parent); return failure("job-limits");
  }
  HANDLE handles[3] = {0};
  DWORD ids[3] = {STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE};
  for (int i = 0; i < 3; ++i) {
    if (!DuplicateHandle(GetCurrentProcess(), GetStdHandle(ids[i]), GetCurrentProcess(),
                         &handles[i], 0, TRUE, DUPLICATE_SAME_ACCESS)) {
      for (int j = 0; j < i; ++j) CloseHandle(handles[j]);
      CloseHandle(job); CloseHandle(cancel); CloseHandle(status); CloseHandle(parent); return failure("stdio");
    }
  }
  STARTUPINFOEXW startup = {0};
  startup.StartupInfo.cb = sizeof(startup);
  startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  startup.StartupInfo.hStdInput = handles[0];
  startup.StartupInfo.hStdOutput = handles[1];
  startup.StartupInfo.hStdError = handles[2];
  SIZE_T size = 0;
  InitializeProcThreadAttributeList(NULL, 1, 0, &size);
  startup.lpAttributeList = HeapAlloc(GetProcessHeap(), 0, size);
  BOOL attributes = startup.lpAttributeList &&
    InitializeProcThreadAttributeList(startup.lpAttributeList, 1, 0, &size);
  BOOL list = attributes && UpdateProcThreadAttribute(startup.lpAttributeList, 0,
    PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles, sizeof(handles), NULL, NULL);
  wchar_t *line = command_line(argc - 4, argv + 4);
  PROCESS_INFORMATION child = {0};
  BOOL created = FALSE;
  DWORD create_error = ERROR_CANCELLED;
  if (list && line && WaitForSingleObject(parent, 0) == WAIT_TIMEOUT &&
      WaitForSingleObject(cancel, 0) == WAIT_TIMEOUT) {
    created = CreateProcessW(argv[4], line, NULL, NULL, TRUE,
      CREATE_SUSPENDED | CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
      NULL, NULL, &startup.StartupInfo, &child);
    create_error = created ? ERROR_SUCCESS : GetLastError();
  }
  free(line);
  if (attributes) DeleteProcThreadAttributeList(startup.lpAttributeList);
  if (startup.lpAttributeList) HeapFree(GetProcessHeap(), 0, startup.lpAttributeList);
  for (int i = 0; i < 3; ++i) CloseHandle(handles[i]);
  if (!created) {
    send_status(status, parent, "ERROR", create_error);
    CloseHandle(job); CloseHandle(cancel); CloseHandle(status); CloseHandle(parent);
    fprintf(stderr, "[owned-process] create-child win32=%lu\n", create_error); return 127;
  }
  /* No child instruction executes before containment. Assignment errors fail closed. */
  if (!AssignProcessToJobObject(job, child.hProcess)) {
    TerminateProcess(child.hProcess, 127); WaitForSingleObject(child.hProcess, INFINITE);
    CloseHandle(child.hThread); CloseHandle(child.hProcess);
    CloseHandle(job); CloseHandle(cancel); CloseHandle(status); CloseHandle(parent); return failure("assign-job");
  }
  if (ResumeThread(child.hThread) == (DWORD)-1) {
    TerminateJobObject(job, 127); WaitForSingleObject(child.hProcess, INFINITE);
    CloseHandle(child.hThread); CloseHandle(child.hProcess);
    CloseHandle(job); CloseHandle(cancel); CloseHandle(status); CloseHandle(parent); return failure("resume-child");
  }
  CloseHandle(child.hThread);
  BOOL stopping = FALSE, exited = FALSE, job_empty = FALSE;
  DWORD code = 127;
  for (;;) {
    HANDLE waits[3] = {parent, cancel, child.hProcess};
    DWORD wait = WaitForMultipleObjects(exited ? 2 : 3, waits, FALSE, 20);
    if ((wait == WAIT_OBJECT_0 || wait == WAIT_OBJECT_0 + 1) && !stopping) {
      stopping = TRUE;
      if (!TerminateJobObject(job, 130)) { code = 127; break; }
    }
    if (!exited && WaitForSingleObject(child.hProcess, 0) == WAIT_OBJECT_0) {
      exited = TRUE;
      if (!GetExitCodeProcess(child.hProcess, &code)) { code = 127; break; }
    }
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION active = {0};
    if (!QueryInformationJobObject(job, JobObjectBasicAccountingInformation, &active, sizeof(active), NULL)) {
      code = 127; break;
    }
    if (active.ActiveProcesses == 0) { job_empty = TRUE; code = settled_root_code(child.hProcess, stopping); break; }
    if (stopping) Sleep(10);
  }
  if (job_empty && !send_status(status, parent, "EXIT", code)) code = 127;
  CloseHandle(child.hProcess);
  CloseHandle(job); CloseHandle(cancel); CloseHandle(status); CloseHandle(parent);
  return (int)code;
}
