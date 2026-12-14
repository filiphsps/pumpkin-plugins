// Adapt the Market client's WASI 0.2 GET requests to wasi:http/client@0.3.0.
// A negative handle identifies an HTTP pollable or stream in the shared IO API.
#include "wasi-http.h"
#include "http.h"
#include <algorithm>
#include <array>
#include <cstdlib>
#include <cstring>
#include <map>
#include <memory>
#include <string>
#include <vector>

namespace {
struct Request {
    p3_http_own_headers_t headers{};
    p3_http_scheme_t scheme{};
    std::string authority;
    std::string path;
    ~Request() {
        if (headers.__handle)
            p3_http_fields_drop_own(headers);
    }
};

struct Exchange {
    http_waitable_set_t waiters = http_waitable_set_new();
    http_subtask_t task = 0;
    p3_client_result_own_response_error_code_t result{};
    p3_http_result_option_own_trailers_error_code_t noTrailers{};
    p3_http_future_result_option_own_trailers_error_code_writer_t trailers = 0;
    bool ready = false;
    bool taken = false;

    bool poll(bool block) {
        while (!ready) {
            http_event_t event{};
            if (block)
                http_waitable_set_wait(waiters, &event);
            else
                http_waitable_set_poll(waiters, &event);
            if (event.event == HTTP_EVENT_NONE)
                return false;
            if (event.event == HTTP_EVENT_FUTURE_WRITE) {
                p3_http_future_result_option_own_trailers_error_code_drop_writable(trailers);
                trailers = 0;
            }
            if (event.event == HTTP_EVENT_SUBTASK && event.code == HTTP_SUBTASK_RETURNED) {
                http_subtask_drop(task);
                task = 0;
                ready = true;
            }
        }
        return true;
    }

    ~Exchange() {
        // Synchronous cancellation requires detaching from the waitable set first.
        if (task) {
            http_waitable_join(task, 0);
            const auto status = http_subtask_cancel(task);
            ready = status == HTTP_SUBTASK_RETURNED;
            http_subtask_drop(task);
        }
        if (trailers) {
            http_waitable_join(trailers, 0);
            p3_http_future_result_option_own_trailers_error_code_cancel_write(trailers);
            p3_http_future_result_option_own_trailers_error_code_drop_writable(trailers);
        }
        if (ready && !taken) {
            if (result.is_err)
                p3_http_error_code_free(&result.val.err);
            else
                p3_http_response_drop_own(result.val.ok);
        }
        http_waitable_set_drop(waiters);
    }
};

struct Body {
    p3_http_stream_u8_t stream = 0;
    p3_http_future_result_void_error_code_writer_t completion = 0;
    http_waitable_set_t waiters = http_waitable_set_new();
    std::array<uint8_t, 4096> buffer{};
    size_t offset = 0;
    size_t length = 0;
    bool pending = false;
    bool closed = false;

    bool poll(bool block) {
        if (closed || offset < length)
            return true;
        http_waitable_status_t status = HTTP_WAITABLE_STATUS_BLOCKED;
        if (!pending) {
            status = p3_http_stream_u8_read(stream, buffer.data(), buffer.size());
            if (status == HTTP_WAITABLE_STATUS_BLOCKED) {
                http_waitable_join(stream, waiters);
                pending = true;
            }
        }
        if (pending) {
            http_event_t event{};
            if (block)
                http_waitable_set_wait(waiters, &event);
            else
                http_waitable_set_poll(waiters, &event);
            if (event.event != HTTP_EVENT_STREAM_READ)
                return false;
            status = event.code;
            pending = false;
        }
        closed = HTTP_WAITABLE_STATE(status) != HTTP_WAITABLE_COMPLETED;
        offset = 0;
        length = HTTP_WAITABLE_COUNT(status);
        return true;
    }

    ~Body() {
        if (pending) {
            http_waitable_join(stream, 0);
            p3_http_stream_u8_cancel_read(stream);
        }
        p3_http_stream_u8_drop_readable(stream);
        p3_http_result_void_error_code_t done{};
        if (p3_http_future_result_void_error_code_write(completion, &done) == HTTP_WAITABLE_STATUS_BLOCKED) {
            http_waitable_join(completion, waiters);
            http_event_t event{};
            http_waitable_set_wait(waiters, &event);
        }
        p3_http_future_result_void_error_code_drop_writable(completion);
        http_waitable_set_drop(waiters);
    }
};

std::map<int32_t, Request> requests;
std::map<int32_t, std::unique_ptr<Exchange>> exchanges;
std::map<int32_t, std::shared_ptr<Body>> bodies;
int32_t nextHandle = -1;
http_string_t asString(std::string &value) {
    return {reinterpret_cast<uint8_t *>(value.data()), value.size()};
}

bool timeout(bool (*set)(p3_http_borrow_request_options_t, uint64_t *, p3_http_request_options_error_t *),
             int32_t handle, uint64_t *duration) {
    p3_http_request_options_error_t error{};
    if (set({handle}, duration, &error))
        return true;
    p3_http_request_options_error_free(&error);
    return false;
}
} // namespace

wasi_http_types_own_fields_t wasi_http_types_constructor_fields() {
    return {p3_http_constructor_fields().__handle};
}
void wasi_http_types_fields_drop_own(wasi_http_types_own_fields_t fields) {
    p3_http_fields_drop_own({fields.__handle});
}
bool wasi_http_types_method_fields_set(wasi_http_types_borrow_fields_t self,
                                       wasi_http_types_field_name_t *name,
                                       wasi_http_types_list_field_value_t *value,
                                       wasi_http_types_header_error_t *err) {
    http_string_t key{name->ptr, name->len};
    std::vector<p3_http_field_value_t> entries;
    for (size_t i = 0; i < value->len; ++i)
        entries.push_back({value->ptr[i].ptr, value->ptr[i].len});
    p3_http_list_field_value_t values{entries.data(), entries.size()};
    p3_http_header_error_t error{};
    if (p3_http_method_fields_set({self.__handle}, &key, &values, &error))
        return true;
    err->tag =
        error.tag <= P3_HTTP_HEADER_ERROR_IMMUTABLE ? error.tag : WASI_HTTP_TYPES_HEADER_ERROR_INVALID_SYNTAX;
    p3_http_header_error_free(&error);
    return false;
}

wasi_http_types_own_outgoing_request_t
wasi_http_types_constructor_outgoing_request(wasi_http_types_own_headers_t headers) {
    const auto id = nextHandle--;
    requests[id].headers = {headers.__handle};
    return {id};
}
void wasi_http_types_outgoing_request_drop_own(wasi_http_types_own_outgoing_request_t self) {
    requests.erase(self.__handle);
}
bool wasi_http_types_method_outgoing_request_set_method(wasi_http_types_borrow_outgoing_request_t,
                                                        wasi_http_types_method_t *method) {
    return method->tag == WASI_HTTP_TYPES_METHOD_GET;
}
bool wasi_http_types_method_outgoing_request_set_scheme(wasi_http_types_borrow_outgoing_request_t self,
                                                        wasi_http_types_scheme_t *scheme) {
    if (!scheme || scheme->tag == WASI_HTTP_TYPES_SCHEME_OTHER)
        return false;
    requests.at(self.__handle).scheme.tag = scheme->tag;
    return true;
}
bool wasi_http_types_method_outgoing_request_set_authority(wasi_http_types_borrow_outgoing_request_t self,
                                                           plugin_string_t *name) {
    if (!name)
        return false;
    requests.at(self.__handle).authority.assign(reinterpret_cast<char *>(name->ptr), name->len);
    return true;
}
bool wasi_http_types_method_outgoing_request_set_path_with_query(
    wasi_http_types_borrow_outgoing_request_t self, plugin_string_t *path) {
    if (!path)
        return false;
    requests.at(self.__handle).path.assign(reinterpret_cast<char *>(path->ptr), path->len);
    return true;
}

wasi_http_types_own_request_options_t wasi_http_types_constructor_request_options() {
    return {p3_http_constructor_request_options().__handle};
}
void wasi_http_types_request_options_drop_own(wasi_http_types_own_request_options_t self) {
    p3_http_request_options_drop_own({self.__handle});
}
bool wasi_http_types_method_request_options_set_connect_timeout(wasi_http_types_borrow_request_options_t self,
                                                                uint64_t *duration) {
    return timeout(p3_http_method_request_options_set_connect_timeout, self.__handle, duration);
}
bool wasi_http_types_method_request_options_set_first_byte_timeout(
    wasi_http_types_borrow_request_options_t self, uint64_t *duration) {
    return timeout(p3_http_method_request_options_set_first_byte_timeout, self.__handle, duration);
}
bool wasi_http_types_method_request_options_set_between_bytes_timeout(
    wasi_http_types_borrow_request_options_t self, uint64_t *duration) {
    return timeout(p3_http_method_request_options_set_between_bytes_timeout, self.__handle, duration);
}

bool wasi_http_outgoing_handler_handle(wasi_http_outgoing_handler_own_outgoing_request_t request,
                                       wasi_http_outgoing_handler_own_request_options_t *options,
                                       wasi_http_outgoing_handler_own_future_incoming_response_t *ret,
                                       wasi_http_outgoing_handler_error_code_t *err) {
    auto input = requests.extract(request.__handle);
    auto &source = input.mapped();
    auto exchange = std::make_unique<Exchange>();
    p3_http_tuple2_own_request_future_result_void_error_code_t created{};
    auto trailers = p3_http_future_result_option_own_trailers_error_code_new(&exchange->trailers);
    p3_http_own_request_options_t opts{options ? options->__handle : 0};
    p3_http_static_request_new(source.headers, nullptr, trailers, options ? &opts : nullptr, &created);
    source.headers = {};
    p3_http_future_result_void_error_code_drop_readable(created.f1);
    auto authority = asString(source.authority);
    auto path = asString(source.path);
    p3_http_borrow_request_t target{created.f0.__handle};
    p3_http_method_t method{};
    method.tag = P3_HTTP_METHOD_GET;
    if (p3_http_future_result_option_own_trailers_error_code_write(
            exchange->trailers, &exchange->noTrailers) == HTTP_WAITABLE_STATUS_BLOCKED)
        http_waitable_join(exchange->trailers, exchange->waiters);
    else {
        p3_http_future_result_option_own_trailers_error_code_drop_writable(exchange->trailers);
        exchange->trailers = 0;
    }
    if (!p3_http_method_request_set_method(target, &method) ||
        !p3_http_method_request_set_scheme(target, &source.scheme) ||
        !p3_http_method_request_set_authority(target, &authority) ||
        !p3_http_method_request_set_path_with_query(target, &path)) {
        p3_http_request_drop_own(created.f0);
        err->tag = WASI_HTTP_TYPES_ERROR_CODE_HTTP_REQUEST_URI_INVALID;
        return false;
    }
    const auto status = p3_client_send(created.f0, &exchange->result);
    exchange->ready = HTTP_SUBTASK_STATE(status) == HTTP_SUBTASK_RETURNED;
    exchange->task = HTTP_SUBTASK_HANDLE(status);
    if (exchange->task)
        http_waitable_join(exchange->task, exchange->waiters);
    ret->__handle = nextHandle--;
    exchanges.emplace(ret->__handle, std::move(exchange));
    return true;
}

wasi_http_types_own_pollable_t wasi_http_types_method_future_incoming_response_subscribe(
    wasi_http_types_borrow_future_incoming_response_t self) {
    return {self.__handle};
}
bool wasi_http_types_method_future_incoming_response_get(
    wasi_http_types_borrow_future_incoming_response_t self,
    wasi_http_types_result_result_own_incoming_response_error_code_void_t *ret) {
    auto &exchange = *exchanges.at(self.__handle);
    if (!exchange.poll(false))
        return false;
    ret->is_err = exchange.taken;
    if (exchange.taken)
        return true;
    exchange.taken = true;
    auto &out = ret->val.ok;
    out.is_err = exchange.result.is_err;
    if (out.is_err) {
        // Both versions use the same error-code variant and payload layout.
        static_assert(sizeof(out.val.err) == sizeof(exchange.result.val.err));
        memcpy(&out.val.err, &exchange.result.val.err, sizeof(out.val.err));
    } else
        out.val.ok = {exchange.result.val.ok.__handle};
    return true;
}
void wasi_http_types_future_incoming_response_drop_own(wasi_http_types_own_future_incoming_response_t self) {
    exchanges.erase(self.__handle);
}
uint16_t
wasi_http_types_method_incoming_response_status(wasi_http_types_borrow_incoming_response_t response) {
    return p3_http_method_response_get_status_code({response.__handle});
}
bool wasi_http_types_method_incoming_response_consume(wasi_http_types_borrow_incoming_response_t self,
                                                      wasi_http_types_own_incoming_body_t *ret) {
    if (bodies.count(self.__handle))
        return false;
    auto body = std::make_shared<Body>();
    auto completion = p3_http_future_result_void_error_code_new(&body->completion);
    p3_http_tuple2_stream_u8_future_result_option_own_trailers_error_code_t stream{};
    p3_http_static_response_consume_body({self.__handle}, completion, &stream);
    body->stream = stream.f0;
    p3_http_future_result_option_own_trailers_error_code_drop_readable(stream.f1);
    ret->__handle = nextHandle--;
    bodies[self.__handle] = body;
    bodies[ret->__handle] = std::move(body);
    return true;
}
void wasi_http_types_incoming_response_drop_own(wasi_http_types_own_incoming_response_t self) {
    if (!bodies.erase(self.__handle))
        p3_http_response_drop_own({self.__handle});
}
bool wasi_http_types_method_incoming_body_stream(wasi_http_types_borrow_incoming_body_t self,
                                                 wasi_http_types_own_input_stream_t *ret) {
    ret->__handle = nextHandle--;
    bodies[ret->__handle] = bodies.at(self.__handle);
    return true;
}
void wasi_http_types_incoming_body_drop_own(wasi_http_types_own_incoming_body_t self) {
    bodies.erase(self.__handle);
}

bool httpRead(wasi_io_streams_borrow_input_stream_t self, uint64_t len, plugin_list_u8_t *ret,
              wasi_io_streams_stream_error_t *err) {
    auto &body = *bodies.at(self.__handle);
    *ret = {};
    if (!body.poll(false))
        return true;
    if (body.closed && body.length == body.offset) {
        err->tag = WASI_IO_STREAMS_STREAM_ERROR_CLOSED;
        return false;
    }
    ret->len = std::min<uint64_t>(len, body.length - body.offset);
    if (ret->len == 0)
        return true;
    ret->ptr = static_cast<uint8_t *>(malloc(ret->len));
    if (!ret->ptr) {
        ret->len = 0;
        err->tag = WASI_IO_STREAMS_STREAM_ERROR_LAST_OPERATION_FAILED;
        err->val.last_operation_failed = {};
        return false;
    }
    memcpy(ret->ptr, body.buffer.data() + body.offset, ret->len);
    body.offset += ret->len;
    return true;
}
void httpDropInputStream(wasi_io_streams_own_input_stream_t stream) { bodies.erase(stream.__handle); }
wasi_io_streams_own_pollable_t httpSubscribe(wasi_io_streams_borrow_input_stream_t self) {
    return {self.__handle};
}
bool httpReady(wasi_io_poll_borrow_pollable_t self) {
    if (auto it = exchanges.find(self.__handle); it != exchanges.end())
        return it->second->poll(false);
    return bodies.at(self.__handle)->poll(false);
}
void httpBlock(wasi_io_poll_borrow_pollable_t self) {
    if (auto it = exchanges.find(self.__handle); it != exchanges.end())
        it->second->poll(true);
    else
        bodies.at(self.__handle)->poll(true);
}
// Pollables borrow the wait set from their parent future or stream.
void httpDropPollable(wasi_io_poll_own_pollable_t) {}

#ifndef PUMPKIN_WASI_SOCKETS
bool wasi_io_streams_method_input_stream_read(wasi_io_streams_borrow_input_stream_t self, uint64_t len,
                                              plugin_list_u8_t *ret, wasi_io_streams_stream_error_t *err) {
    return httpRead(self, len, ret, err);
}
void wasi_io_streams_input_stream_drop_own(wasi_io_streams_own_input_stream_t stream) {
    httpDropInputStream(stream);
}
wasi_io_streams_own_pollable_t
wasi_io_streams_method_input_stream_subscribe(wasi_io_streams_borrow_input_stream_t self) {
    return httpSubscribe(self);
}
bool wasi_io_poll_method_pollable_ready(wasi_io_poll_borrow_pollable_t self) { return httpReady(self); }
void wasi_io_poll_method_pollable_block(wasi_io_poll_borrow_pollable_t self) { httpBlock(self); }
void wasi_io_poll_pollable_drop_own(wasi_io_poll_own_pollable_t self) { httpDropPollable(self); }
#endif
