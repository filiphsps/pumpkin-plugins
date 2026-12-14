#pragma once
#include "plugin.h"

void httpDropInputStream(wasi_io_streams_own_input_stream_t);
bool httpRead(wasi_io_streams_borrow_input_stream_t, uint64_t, plugin_list_u8_t *,
              wasi_io_streams_stream_error_t *);
wasi_io_streams_own_pollable_t httpSubscribe(wasi_io_streams_borrow_input_stream_t);
bool httpReady(wasi_io_poll_borrow_pollable_t);
void httpBlock(wasi_io_poll_borrow_pollable_t);
void httpDropPollable(wasi_io_poll_own_pollable_t);
