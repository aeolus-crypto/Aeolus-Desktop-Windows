# Built by windows/build_windows.sh.
cmake_minimum_required(VERSION 3.16)
project(aeolus_engine CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

set(ZEPHYR_FFI_LIB "" CACHE FILEPATH "libzephyr_wallet_ffi.a, see windows/engine-win.env")
option(AEOLUS_TEST_STAGENET "for tests against a private stagenet only, never for a release" OFF)
if(NOT EXISTS "${ZEPHYR_FFI_LIB}")
  message(FATAL_ERROR "ZEPHYR_FFI_LIB not found: ${ZEPHYR_FFI_LIB}")
endif()
find_package(Threads REQUIRED)

add_executable(aeolus-engine aeolus_engine_main.cpp engine_sandbox.cpp)
target_include_directories(aeolus-engine PRIVATE third_party third_party/rapidjson/include)
target_compile_definitions(aeolus-engine PRIVATE WIN32_LEAN_AND_MEAN _WIN32_WINNT=0x0A00 _GLIBCXX_ASSERTIONS)
if(AEOLUS_TEST_STAGENET)
  target_compile_definitions(aeolus-engine PRIVATE AEOLUS_TEST_STAGENET)
endif()
# FORTIFY needs optimisation; undefine first so a distribution default doesn't clash with ours.
target_compile_options(aeolus-engine PRIVATE -Wall -Wextra -fstack-protector-strong -Wformat -Werror=format-security
  $<$<NOT:$<CONFIG:Debug>>:-U_FORTIFY_SOURCE -D_FORTIFY_SOURCE=2>)
# one file, so there is no DLL that could be replaced
target_link_libraries(aeolus-engine PRIVATE "${ZEPHYR_FFI_LIB}" Threads::Threads
  kernel32 ntdll userenv ws2_32 dbghelp bcrypt advapi32 crypt32)
target_link_options(aeolus-engine PRIVATE -static -Wl,--gc-sections
  -Wl,--dynamicbase -Wl,--nxcompat -Wl,--high-entropy-va -Wl,--build-id=sha1)
