/* Test the production walk against fixed snapshots without a production test switch. */
#define wmain brief_process_host_main
#include "../../src/native/windows-process-host/host.c"
#undef wmain

int wmain(void) {
  const memory_process rows[] = {
    {10, 11}, {11, 10}, {20, 0}, {21, 20}, {30, 10}, {40, 0}, {50, 50}
  };
  const size_t count = sizeof(rows) / sizeof(rows[0]);
  const DWORD ordinary[] = {20}, cyclic[] = {10}, overlapping[] = {20, 21, 20};
  printf("{\"unrelatedCycle\":%d,\"leadsIntoCycle\":%d,\"root\":%d,\"descendant\":%d,"
         "\"other\":%d,\"self\":%d,\"missing\":%d,\"reachableCycle\":%d,"
         "\"nestedCycle\":%d,\"overlapping\":%d}\n",
    memory_descendant(10, rows, count, ordinary, 1),
    memory_descendant(30, rows, count, ordinary, 1),
    memory_descendant(20, rows, count, ordinary, 1),
    memory_descendant(21, rows, count, ordinary, 1),
    memory_descendant(40, rows, count, ordinary, 1),
    memory_descendant(50, rows, count, ordinary, 1),
    memory_descendant(99, rows, count, ordinary, 1),
    memory_descendant(11, rows, count, cyclic, 1),
    memory_descendant(30, rows, count, cyclic, 1),
    memory_descendant(21, rows, count, overlapping, 3));
  return 0;
}
