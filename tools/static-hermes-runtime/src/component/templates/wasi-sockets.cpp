// Keep the plugins' WASI 0.2 IPv4 API on top of WASI 0.3 libc sockets.
#include "plugin.h"
#ifdef PUMPKIN_WASI_HTTP
#include "wasi-http.h"
#endif
#include <algorithm>
#include <cerrno>
#include <cstdlib>
#include <cstring>
#include <map>
#include <poll.h>
#include <sys/socket.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include <fcntl.h>
#include <unistd.h>
#include <vector>
#include <time.h>

#ifdef WASI_SOCKETS_TCP_SHUTDOWN_TYPE_SEND
namespace {
using Address = wasi_sockets_network_ip_socket_address_t;
using Error = wasi_sockets_network_error_code_t;
using StreamError = wasi_io_streams_stream_error_t;

bool fail(Error *err, int code = errno) {
    switch (code) {
    case EAGAIN:
    case EINPROGRESS:
        *err = WASI_SOCKETS_NETWORK_ERROR_CODE_WOULD_BLOCK;
        break;
    case EACCES:
    case EPERM:
        *err = WASI_SOCKETS_NETWORK_ERROR_CODE_ACCESS_DENIED;
        break;
    case EADDRINUSE:
        *err = WASI_SOCKETS_NETWORK_ERROR_CODE_ADDRESS_IN_USE;
        break;
    case EADDRNOTAVAIL:
        *err = WASI_SOCKETS_NETWORK_ERROR_CODE_ADDRESS_NOT_BINDABLE;
        break;
    case ENETUNREACH:
    case EHOSTUNREACH:
        *err = WASI_SOCKETS_NETWORK_ERROR_CODE_REMOTE_UNREACHABLE;
        break;
    case ECONNREFUSED:
        *err = WASI_SOCKETS_NETWORK_ERROR_CODE_CONNECTION_REFUSED;
        break;
    case ECONNRESET:
        *err = WASI_SOCKETS_NETWORK_ERROR_CODE_CONNECTION_RESET;
        break;
    case ECONNABORTED:
        *err = WASI_SOCKETS_NETWORK_ERROR_CODE_CONNECTION_ABORTED;
        break;
    case ETIMEDOUT:
        *err = WASI_SOCKETS_NETWORK_ERROR_CODE_TIMEOUT;
        break;
    case EMSGSIZE:
        *err = WASI_SOCKETS_NETWORK_ERROR_CODE_DATAGRAM_TOO_LARGE;
        break;
    case EAFNOSUPPORT:
        *err = WASI_SOCKETS_NETWORK_ERROR_CODE_NOT_SUPPORTED;
        break;
    case EINVAL:
        *err = WASI_SOCKETS_NETWORK_ERROR_CODE_INVALID_ARGUMENT;
        break;
    case ENOMEM:
        *err = WASI_SOCKETS_NETWORK_ERROR_CODE_OUT_OF_MEMORY;
        break;
    default:
        *err = WASI_SOCKETS_NETWORK_ERROR_CODE_UNKNOWN;
    }
    return false;
}

bool nonblocking(int fd, int32_t *handle, Error *err) {
    if (fd < 0)
        return fail(err);
    if (fcntl(fd, F_SETFL, O_NONBLOCK) < 0) {
        fail(err);
        close(fd);
        return false;
    }
    *handle = fd;
    return true;
}

bool createSocket(uint8_t family, int type, int32_t *handle, Error *err) {
    if (family != WASI_SOCKETS_NETWORK_IP_ADDRESS_FAMILY_IPV4)
        return fail(err, EAFNOSUPPORT);
    return nonblocking(socket(AF_INET, type, 0), handle, err);
}

bool endpoint(const Address &src, sockaddr_in &dst, Error *err) {
    if (src.tag != WASI_SOCKETS_NETWORK_IP_SOCKET_ADDRESS_IPV4)
        return fail(err, EAFNOSUPPORT);
    dst.sin_family = AF_INET;
    dst.sin_port = htons(src.val.ipv4.port);
    memcpy(&dst.sin_addr, &src.val.ipv4.address, sizeof(dst.sin_addr));
    return true;
}

void setAddress(const sockaddr_in &src, Address *dst) {
    dst->tag = WASI_SOCKETS_NETWORK_IP_SOCKET_ADDRESS_IPV4;
    dst->val.ipv4.port = ntohs(src.sin_port);
    memcpy(&dst->val.ipv4.address, &src.sin_addr, sizeof(src.sin_addr));
}

bool bindSocket(int fd, const Address &address, Error *err) {
    sockaddr_in addr{};
    if (!endpoint(address, addr, err))
        return false;
    return bind(fd, reinterpret_cast<sockaddr *>(&addr), sizeof(addr)) == 0 || fail(err);
}

bool socketAddress(int fd, bool peer, Address *out, Error *err) {
    sockaddr_in addr{};
    socklen_t len = sizeof(addr);
    auto *raw = reinterpret_cast<sockaddr *>(&addr);
    if ((peer ? getpeername(fd, raw, &len) : getsockname(fd, raw, &len)) < 0)
        return fail(err);
    setAddress(addr, out);
    return true;
}

// check-write promises the entire next write. Keep at most one chunk until
// a non-blocking send has consumed every byte, including after a short write.
constexpr size_t chunkSize = 16384;
std::map<int, std::vector<uint8_t>> pending;
std::map<int, int> backlogs;

bool closed(StreamError *err) {
    err->tag = WASI_IO_STREAMS_STREAM_ERROR_CLOSED;
    return false;
}

bool drain(int fd, StreamError *err) {
    auto it = pending.find(fd);
    if (it == pending.end())
        return true;
    auto &bytes = it->second;
    ssize_t sent = send(fd, bytes.data(), bytes.size(), 0);
    if (sent < 0)
        return errno == EAGAIN || closed(err);
    if (sent == 0)
        return closed(err);
    if (size_t(sent) == bytes.size())
        pending.erase(it);
    else
        bytes.erase(bytes.begin(), bytes.begin() + sent);
    return true;
}
} // namespace

wasi_sockets_instance_network_own_network_t wasi_sockets_instance_network_instance_network() {
    return {0};
}
void wasi_sockets_network_network_drop_own(wasi_sockets_network_own_network_t) {
}

bool wasi_sockets_tcp_create_socket_create_tcp_socket(uint8_t family, wasi_sockets_tcp_own_tcp_socket_t *ret,
                                                      Error *err) {
    return createSocket(family, SOCK_STREAM, &ret->__handle, err);
}

using Tcp = wasi_sockets_tcp_borrow_tcp_socket_t;
bool wasi_sockets_tcp_method_tcp_socket_start_bind(Tcp self, wasi_sockets_tcp_borrow_network_t, Address *address,
                                                   Error *err) {
    return bindSocket(self.__handle, *address, err);
}

bool wasi_sockets_tcp_method_tcp_socket_finish_bind(Tcp, Error *) {
    return true;
}

bool wasi_sockets_tcp_method_tcp_socket_set_listen_backlog_size(Tcp self, uint64_t n, Error *err) {
    if (n == 0)
        return fail(err, EINVAL);
    backlogs[self.__handle] = int(std::min<uint64_t>(n, SOMAXCONN));
    return true;
}

bool wasi_sockets_tcp_method_tcp_socket_start_listen(Tcp self, Error *err) {
    auto it = backlogs.find(self.__handle);
    int backlog = it == backlogs.end() ? SOMAXCONN : it->second;
    return listen(self.__handle, backlog) == 0 || fail(err);
}

bool wasi_sockets_tcp_method_tcp_socket_finish_listen(Tcp, Error *) {
    return true;
}

bool wasi_sockets_tcp_method_tcp_socket_accept(
    Tcp self, wasi_sockets_tcp_tuple3_own_tcp_socket_own_input_stream_own_output_stream_t *ret, Error *err) {
    int32_t fd;
    if (!nonblocking(accept(self.__handle, nullptr, nullptr), &fd, err))
        return false;
    *ret = {{fd}, {fd}, {fd}};
    return true;
}

bool wasi_sockets_tcp_method_tcp_socket_start_connect(Tcp self, wasi_sockets_tcp_borrow_network_t,
                                                      Address *address, Error *err) {
    sockaddr_in addr{};
    if (!endpoint(*address, addr, err))
        return false;
    return connect(self.__handle, reinterpret_cast<sockaddr *>(&addr), sizeof(addr)) == 0 ||
           errno == EINPROGRESS || fail(err);
}

bool wasi_sockets_tcp_method_tcp_socket_finish_connect(
    Tcp self, wasi_sockets_tcp_tuple2_own_input_stream_own_output_stream_t *ret, Error *err) {
    int fd = self.__handle;
    pollfd p{fd, POLLOUT, 0};
    int ready = poll(&p, 1, 0);
    if (ready < 0)
        return fail(err);
    if (ready == 0)
        return fail(err, EAGAIN);
    int status = 0;
    socklen_t len = sizeof(status);
    if (getsockopt(fd, SOL_SOCKET, SO_ERROR, &status, &len) < 0)
        return fail(err);
    if (status != 0)
        return fail(err, status);
    *ret = {{fd}, {fd}};
    return true;
}

bool wasi_sockets_tcp_method_tcp_socket_local_address(Tcp self, Address *out, Error *err) {
    return socketAddress(self.__handle, false, out, err);
}
bool wasi_sockets_tcp_method_tcp_socket_remote_address(Tcp self, Address *out, Error *err) {
    return socketAddress(self.__handle, true, out, err);
}

bool wasi_sockets_tcp_method_tcp_socket_shutdown(Tcp self, uint8_t how, Error *err) {
    int mode = how == WASI_SOCKETS_TCP_SHUTDOWN_TYPE_SEND      ? SHUT_WR
               : how == WASI_SOCKETS_TCP_SHUTDOWN_TYPE_RECEIVE ? SHUT_RD
                                                               : SHUT_RDWR;
    return shutdown(self.__handle, mode) == 0 || fail(err);
}

void wasi_sockets_tcp_tcp_socket_drop_own(wasi_sockets_tcp_own_tcp_socket_t socket) {
    backlogs.erase(socket.__handle);
    pending.erase(socket.__handle);
    close(socket.__handle);
}

// Input and output streams borrow the descriptor. The socket owns it.
void wasi_io_streams_input_stream_drop_own([[maybe_unused]] wasi_io_streams_own_input_stream_t self) {
#ifdef PUMPKIN_WASI_HTTP
    if (self.__handle < 0)
        return httpDropInputStream(self);
#endif
}
void wasi_io_streams_output_stream_drop_own(wasi_io_streams_own_output_stream_t) {
}

bool wasi_io_streams_method_input_stream_read(wasi_io_streams_borrow_input_stream_t self, uint64_t len,
                                              plugin_list_u8_t *out, StreamError *err) {
#ifdef PUMPKIN_WASI_HTTP
    if (self.__handle < 0)
        return httpRead(self, len, out, err);
#endif
    *out = {};
    if (len == 0)
        return true;
    size_t size = std::min<uint64_t>(len, chunkSize);
    auto *data = static_cast<uint8_t *>(malloc(size));
    if (!data)
        return closed(err);
    ssize_t n = recv(self.__handle, data, size, 0);
    if (n <= 0) {
        bool wait = n < 0 && errno == EAGAIN;
        free(data);
        return wait || closed(err);
    }
    *out = {data, size_t(n)};
    return true;
}

bool wasi_io_streams_method_output_stream_check_write(wasi_io_streams_borrow_output_stream_t self, uint64_t *ret,
                                                      StreamError *err) {
    if (!drain(self.__handle, err))
        return false;
    *ret = pending.count(self.__handle) ? 0 : chunkSize;
    return true;
}

bool wasi_io_streams_method_output_stream_write(wasi_io_streams_borrow_output_stream_t self,
                                                plugin_list_u8_t *data, StreamError *err) {
    if (!data->len)
        return true;
    if (data->len > chunkSize || pending.count(self.__handle))
        return closed(err);
    pending[self.__handle].assign(data->ptr, data->ptr + data->len);
    return drain(self.__handle, err);
}

bool wasi_io_streams_method_output_stream_flush(wasi_io_streams_borrow_output_stream_t self, StreamError *err) {
    return drain(self.__handle, err);
}

using Udp = wasi_sockets_udp_borrow_udp_socket_t;
bool wasi_sockets_udp_create_socket_create_udp_socket(uint8_t family, wasi_sockets_udp_own_udp_socket_t *ret,
                                                      Error *err) {
    return createSocket(family, SOCK_DGRAM, &ret->__handle, err);
}
bool wasi_sockets_udp_method_udp_socket_start_bind(Udp self, wasi_sockets_udp_borrow_network_t, Address *addr,
                                                   Error *err) {
    return bindSocket(self.__handle, *addr, err);
}
bool wasi_sockets_udp_method_udp_socket_finish_bind(Udp, Error *) {
    return true;
}

bool wasi_sockets_udp_method_udp_socket_stream(
    Udp self, Address *remote,
    wasi_sockets_udp_tuple2_own_incoming_datagram_stream_own_outgoing_datagram_stream_t *ret, Error *err) {
    if (remote) {
        sockaddr_in addr{};
        if (!endpoint(*remote, addr, err))
            return false;
        if (connect(self.__handle, reinterpret_cast<sockaddr *>(&addr), sizeof(addr)) < 0)
            return fail(err);
    }
    *ret = {{self.__handle}, {self.__handle}};
    return true;
}

bool wasi_sockets_udp_method_udp_socket_local_address(Udp self, Address *out, Error *err) {
    return socketAddress(self.__handle, false, out, err);
}

bool wasi_sockets_udp_method_outgoing_datagram_stream_check_send(
    wasi_sockets_udp_borrow_outgoing_datagram_stream_t, uint64_t *ret, Error *) {
    *ret = 1;
    return true;
}

bool wasi_sockets_udp_method_outgoing_datagram_stream_send(wasi_sockets_udp_borrow_outgoing_datagram_stream_t self,
                                                           wasi_sockets_udp_list_outgoing_datagram_t *datagrams,
                                                           uint64_t *ret, Error *err) {
    *ret = 0;
    if (!datagrams->len)
        return true;
    const auto &packet = datagrams->ptr[0];
    const auto &remote = packet.remote_address;
    sockaddr_in addr{};
    if (remote.is_some && !endpoint(remote.val, addr, err))
        return false;
    auto sent =
        sendto(self.__handle, packet.data.ptr, packet.data.len, 0,
               remote.is_some ? reinterpret_cast<sockaddr *>(&addr) : nullptr, remote.is_some ? sizeof(addr) : 0);
    if (sent < 0)
        return fail(err);
    *ret = 1;
    return true;
}

// A short batch is permitted. A single full-size IPv4 packet bounds guest
// allocations even if the requested datagram count is large.
bool wasi_sockets_udp_method_incoming_datagram_stream_receive(
    wasi_sockets_udp_borrow_incoming_datagram_stream_t self, uint64_t max,
    wasi_sockets_udp_list_incoming_datagram_t *ret, Error *err) {
    *ret = {};
    if (!max)
        return true;
    constexpr size_t capacity = 65507;
    auto *data = static_cast<uint8_t *>(malloc(capacity));
    if (!data)
        return fail(err, ENOMEM);
    sockaddr_in addr{};
    socklen_t len = sizeof(addr);
    auto n = recvfrom(self.__handle, data, capacity, 0, reinterpret_cast<sockaddr *>(&addr), &len);
    if (n < 0) {
        int code = errno;
        free(data);
        return code == EAGAIN || fail(err, code);
    }
    auto *item = static_cast<wasi_sockets_udp_incoming_datagram_t *>(malloc(sizeof(*ret->ptr)));
    if (!item) {
        free(data);
        return fail(err, ENOMEM);
    }
    item->data = {data, size_t(n)};
    setAddress(addr, &item->remote_address);
    *ret = {item, 1};
    return true;
}

void wasi_sockets_udp_incoming_datagram_stream_drop_own(wasi_sockets_udp_own_incoming_datagram_stream_t) {
}
void wasi_sockets_udp_outgoing_datagram_stream_drop_own(wasi_sockets_udp_own_outgoing_datagram_stream_t) {
}
void wasi_sockets_udp_udp_socket_drop_own(wasi_sockets_udp_own_udp_socket_t socket) {
    close(socket.__handle);
}
#endif

namespace {
struct Wait {
    int fd;
    short events;
    uint64_t deadline;
};

std::map<int32_t, Wait> waits;

wasi_io_poll_own_pollable_t subscribe(Wait wait) {
    int32_t id = 1;
    while (waits.count(id))
        ++id;
    waits.emplace(id, wait);
    return {id};
}

bool pollResource(int32_t id, bool block) {
    const auto it = waits.find(id);
    if (it == waits.end())
        return true;
    const auto &wait = it->second;
    if (wait.fd >= 0) {
        pollfd p{wait.fd, wait.events, 0};
        return poll(&p, 1, block ? -1 : 0) != 0;
    }
    uint64_t now = wasi_clocks_monotonic_clock_now();
    if (now >= wait.deadline)
        return true;
    if (!block)
        return false;
    constexpr uint64_t second = 1000000000;
    uint64_t ns = wait.deadline - now;
    timespec duration{time_t(ns / second), long(ns % second)};
    while (nanosleep(&duration, &duration) != 0 && errno == EINTR) {
    }
    return true;
}
} // namespace

wasi_clocks_monotonic_clock_own_pollable_t wasi_clocks_monotonic_clock_subscribe_duration(uint64_t duration) {
    uint64_t now = wasi_clocks_monotonic_clock_now();
    return subscribe({-1, 0, now + std::min(duration, UINT64_MAX - now)});
}

wasi_io_streams_own_pollable_t
wasi_io_streams_method_input_stream_subscribe(wasi_io_streams_borrow_input_stream_t self) {
#ifdef PUMPKIN_WASI_HTTP
    if (self.__handle < 0)
        return httpSubscribe(self);
#endif
    return subscribe({self.__handle, POLLIN, 0});
}
wasi_io_streams_own_pollable_t
wasi_io_streams_method_output_stream_subscribe(wasi_io_streams_borrow_output_stream_t self) {
    return subscribe({self.__handle, POLLOUT, 0});
}
bool wasi_io_poll_method_pollable_ready(wasi_io_poll_borrow_pollable_t self) {
#ifdef PUMPKIN_WASI_HTTP
    if (self.__handle < 0)
        return httpReady(self);
#endif
    return pollResource(self.__handle, false);
}
void wasi_io_poll_method_pollable_block(wasi_io_poll_borrow_pollable_t self) {
#ifdef PUMPKIN_WASI_HTTP
    if (self.__handle < 0)
        return httpBlock(self);
#endif
    pollResource(self.__handle, true);
}
void wasi_io_poll_pollable_drop_own(wasi_io_poll_own_pollable_t self) {
#ifdef PUMPKIN_WASI_HTTP
    if (self.__handle < 0)
        return httpDropPollable(self);
#endif
    waits.erase(self.__handle);
}
