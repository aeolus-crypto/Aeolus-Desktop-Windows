// What the sandbox of this platform lets through, for tests only.
#include <string>
#include <thread>

#include <errno.h>
#include <sched.h>
#include <sys/prctl.h>
#include <sys/ptrace.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <unistd.h>

std::string sandbox_probe() {
  auto b = [](bool v) { return std::string(v ? "true" : "false"); };
  errno = 0;
  char* argv[] = {(char*)"/bin/true", nullptr};
  int ex = execve("/bin/true", argv, environ);
  int ex_errno = errno;
  long pt = ptrace(PTRACE_TRACEME, 0, nullptr, nullptr);
  int pt_errno = errno;
  int us = unshare(CLONE_NEWUSER);
  int us_errno = errno;
  int pk = socket(AF_PACKET, SOCK_RAW, 0);
  int pk_errno = errno;
  int in = socket(AF_INET, SOCK_STREAM, 0);
  if (in >= 0) close(in);
  bool thread_ok = false;
  std::thread([&] { thread_ok = true; }).join();
  struct rlimit rl{};
  getrlimit(RLIMIT_CORE, &rl);
  return "{\"execBlocked\":" + b(ex == -1 && ex_errno == EPERM) +
         ",\"ptraceBlocked\":" + b(pt == -1 && pt_errno == EPERM) +
         ",\"unshareBlocked\":" + b(us == -1 && us_errno == EPERM) +
         ",\"packetSocketBlocked\":" + b(pk == -1 && pk_errno == EAFNOSUPPORT) +
         ",\"inetSocketAllowed\":" + b(in >= 0) + ",\"threadsWork\":" + b(thread_ok) +
         ",\"dumpable\":" + std::to_string(prctl(PR_GET_DUMPABLE)) +
         ",\"coreSoft\":" + std::to_string((long long)rl.rlim_cur) +
         ",\"coreHard\":" + std::to_string((long long)rl.rlim_max) + "}";
}
