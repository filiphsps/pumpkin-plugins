#include "plugin.h"
#include <time.h>

uint64_t wasi_clocks_monotonic_clock_now() {
    timespec time{};
    clock_gettime(CLOCK_MONOTONIC, &time);
    return static_cast<uint64_t>(time.tv_sec) * 1000000000 + time.tv_nsec;
}

// POSIX stream errors have no separately allocated diagnostic resource.
void wasi_io_error_error_drop_own(wasi_io_error_own_error_t) {}
