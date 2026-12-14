// Keep the plugin kit's WASI 0.2 data directory API on top of WASI 0.3 libc.
#include "plugin.h"
#include <cerrno>
#include <climits>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <dirent.h>
#include <fcntl.h>
#include <string>
#include <sys/stat.h>
#include <unistd.h>

#ifdef WASI_FILESYSTEM_TYPES_DESCRIPTOR_FLAGS_READ
namespace {
using Descriptor = wasi_filesystem_types_borrow_descriptor_t;
using Error = wasi_filesystem_types_error_code_t;
using FileSize = wasi_filesystem_types_filesize_t;
using PathFlags = wasi_filesystem_types_path_flags_t;
using Stat = wasi_filesystem_types_descriptor_stat_t;

bool fail(Error *err, int code = errno) {
    switch (code) {
    case EACCES:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_ACCESS;
        break;
    case EAGAIN:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_WOULD_BLOCK;
        break;
    case EBADF:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_BAD_DESCRIPTOR;
        break;
    case EBUSY:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_BUSY;
        break;
    case EDQUOT:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_QUOTA;
        break;
    case EEXIST:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_EXIST;
        break;
    case EFBIG:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_FILE_TOO_LARGE;
        break;
    case EILSEQ:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_ILLEGAL_BYTE_SEQUENCE;
        break;
    case EINTR:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_INTERRUPTED;
        break;
    case EINVAL:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_INVALID;
        break;
    case EISDIR:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_IS_DIRECTORY;
        break;
    case ELOOP:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_LOOP;
        break;
    case EMLINK:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_TOO_MANY_LINKS;
        break;
    case ENAMETOOLONG:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_NAME_TOO_LONG;
        break;
    case ENODEV:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_NO_DEVICE;
        break;
    case ENOENT:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_NO_ENTRY;
        break;
    case ENOMEM:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_INSUFFICIENT_MEMORY;
        break;
    case ENOSPC:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_INSUFFICIENT_SPACE;
        break;
    case ENOTDIR:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_NOT_DIRECTORY;
        break;
    case ENOTEMPTY:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_NOT_EMPTY;
        break;
    case ENOTSUP:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_UNSUPPORTED;
        break;
    case EOVERFLOW:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_OVERFLOW;
        break;
    case ENOTCAPABLE:
    case EPERM:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_NOT_PERMITTED;
        break;
    case EROFS:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_READ_ONLY;
        break;
    case ESPIPE:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_INVALID_SEEK;
        break;
    case EXDEV:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_CROSS_DEVICE;
        break;
    default:
        *err = WASI_FILESYSTEM_TYPES_ERROR_CODE_IO;
    }
    return false;
}

bool relativePath(const plugin_string_t *path, std::string &out, Error *err) {
    if (!path->len)
        return fail(err, ENOENT);
    if (path->ptr[0] == '/')
        return fail(err, EPERM);
    if (memchr(path->ptr, 0, path->len))
        return fail(err, EINVAL);
    out.assign(reinterpret_cast<const char *>(path->ptr), path->len);
    return true;
}

wasi_filesystem_types_descriptor_type_t fileType(int type) {
    switch (type) {
    case DT_REG:
        return WASI_FILESYSTEM_TYPES_DESCRIPTOR_TYPE_REGULAR_FILE;
    case DT_DIR:
        return WASI_FILESYSTEM_TYPES_DESCRIPTOR_TYPE_DIRECTORY;
    case DT_LNK:
        return WASI_FILESYSTEM_TYPES_DESCRIPTOR_TYPE_SYMBOLIC_LINK;
    case DT_BLK:
        return WASI_FILESYSTEM_TYPES_DESCRIPTOR_TYPE_BLOCK_DEVICE;
    case DT_CHR:
        return WASI_FILESYSTEM_TYPES_DESCRIPTOR_TYPE_CHARACTER_DEVICE;
    case DT_FIFO:
        return WASI_FILESYSTEM_TYPES_DESCRIPTOR_TYPE_FIFO;
    case DT_SOCK:
        return WASI_FILESYSTEM_TYPES_DESCRIPTOR_TYPE_SOCKET;
    default:
        return WASI_FILESYSTEM_TYPES_DESCRIPTOR_TYPE_UNKNOWN;
    }
}

wasi_filesystem_types_option_datetime_t timestamp(timespec time) {
    if (time.tv_sec < 0)
        return {};
    return {true, {static_cast<uint64_t>(time.tv_sec), static_cast<uint32_t>(time.tv_nsec)}};
}

Stat describe(const struct stat &info) {
    return {fileType(IFTODT(info.st_mode)), info.st_nlink,           static_cast<FileSize>(info.st_size),
            timestamp(info.st_atim),        timestamp(info.st_mtim), timestamp(info.st_ctim)};
}
} // namespace

void wasi_filesystem_preopens_get_directories(
    wasi_filesystem_preopens_list_tuple2_own_descriptor_string_t *ret) {
    // Give each caller an owned handle, leaving libc's preopen alive on disposal.
    *ret = {};
    int fd = open("/data", O_RDONLY | O_DIRECTORY);
    if (fd < 0)
        return;
    ret->ptr =
        static_cast<wasi_filesystem_preopens_tuple2_own_descriptor_string_t *>(malloc(sizeof(*ret->ptr)));
    if (!ret->ptr) {
        close(fd);
        return;
    }
    ret->len = 1;
    ret->ptr->f0.__handle = fd;
    plugin_string_dup(&ret->ptr->f1, "data");
}

void wasi_filesystem_types_descriptor_drop_own(wasi_filesystem_types_own_descriptor_t handle) {
    close(handle.__handle);
}

bool wasi_filesystem_types_method_descriptor_open_at(
    Descriptor self, PathFlags pathFlags, plugin_string_t *path, wasi_filesystem_types_open_flags_t openFlags,
    wasi_filesystem_types_descriptor_flags_t flags, wasi_filesystem_types_own_descriptor_t *ret, Error *err) {
    std::string name;
    if (!relativePath(path, name, err))
        return false;
    int mode = O_RDONLY;
    if (flags & WASI_FILESYSTEM_TYPES_DESCRIPTOR_FLAGS_WRITE)
        mode = (flags & WASI_FILESYSTEM_TYPES_DESCRIPTOR_FLAGS_READ) ? O_RDWR : O_WRONLY;
    if (!(pathFlags & WASI_FILESYSTEM_TYPES_PATH_FLAGS_SYMLINK_FOLLOW))
        mode |= O_NOFOLLOW;
    if (openFlags & WASI_FILESYSTEM_TYPES_OPEN_FLAGS_DIRECTORY)
        mode |= O_DIRECTORY;
    if (openFlags & WASI_FILESYSTEM_TYPES_OPEN_FLAGS_CREATE)
        mode |= O_CREAT;
    if (openFlags & WASI_FILESYSTEM_TYPES_OPEN_FLAGS_EXCLUSIVE)
        mode |= O_EXCL;
    if (openFlags & WASI_FILESYSTEM_TYPES_OPEN_FLAGS_TRUNCATE)
        mode |= O_TRUNC;
    int fd = openat(self.__handle, name.c_str(), mode, 0666);
    if (fd < 0)
        return fail(err);
    ret->__handle = fd;
    return true;
}

bool wasi_filesystem_types_method_descriptor_stat(Descriptor self, Stat *ret, Error *err) {
    struct stat info;
    if (fstat(self.__handle, &info) < 0)
        return fail(err);
    *ret = describe(info);
    return true;
}

bool wasi_filesystem_types_method_descriptor_stat_at(Descriptor self, PathFlags pathFlags,
                                                     plugin_string_t *path, Stat *ret, Error *err) {
    std::string name;
    if (!relativePath(path, name, err))
        return false;
    int flags = (pathFlags & WASI_FILESYSTEM_TYPES_PATH_FLAGS_SYMLINK_FOLLOW) ? 0 : AT_SYMLINK_NOFOLLOW;
    struct stat info;
    if (fstatat(self.__handle, name.c_str(), &info, flags) < 0)
        return fail(err);
    *ret = describe(info);
    return true;
}

bool wasi_filesystem_types_method_descriptor_read(Descriptor self, FileSize length, FileSize offset,
                                                  plugin_tuple2_list_u8_bool_t *ret, Error *err) {
    if (length > SSIZE_MAX || offset > INT64_MAX)
        return fail(err, EOVERFLOW);
    auto *data = static_cast<uint8_t *>(malloc(length));
    if (!data && length)
        return fail(err, ENOMEM);
    ssize_t n = pread(self.__handle, data, length, offset);
    if (n < 0) {
        fail(err);
        free(data);
        return false;
    }
    *ret = {{data, static_cast<size_t>(n)}, n == 0 && length != 0};
    return true;
}

bool wasi_filesystem_types_method_descriptor_write(Descriptor self, plugin_list_u8_t *buffer, FileSize offset,
                                                   FileSize *ret, Error *err) {
    if (buffer->len > SSIZE_MAX || offset > INT64_MAX)
        return fail(err, EOVERFLOW);
    ssize_t n = pwrite(self.__handle, buffer->ptr, buffer->len, offset);
    if (n < 0)
        return fail(err);
    *ret = n;
    return true;
}

bool wasi_filesystem_types_method_descriptor_sync_data(Descriptor self, Error *err) {
    return fdatasync(self.__handle) == 0 || fail(err);
}

bool wasi_filesystem_types_method_descriptor_create_directory_at(Descriptor self, plugin_string_t *path,
                                                                 Error *err) {
    std::string name;
    if (!relativePath(path, name, err))
        return false;
    return mkdirat(self.__handle, name.c_str(), 0777) == 0 || fail(err);
}

bool wasi_filesystem_types_method_descriptor_remove_directory_at(Descriptor self, plugin_string_t *path,
                                                                 Error *err) {
    std::string name;
    if (!relativePath(path, name, err))
        return false;
    return unlinkat(self.__handle, name.c_str(), AT_REMOVEDIR) == 0 || fail(err);
}

bool wasi_filesystem_types_method_descriptor_unlink_file_at(Descriptor self, plugin_string_t *path,
                                                            Error *err) {
    std::string name;
    if (!relativePath(path, name, err))
        return false;
    return unlinkat(self.__handle, name.c_str(), 0) == 0 || fail(err);
}

bool wasi_filesystem_types_method_descriptor_rename_at(Descriptor self, plugin_string_t *oldPath,
                                                       Descriptor target, plugin_string_t *newPath,
                                                       Error *err) {
    std::string from, to;
    if (!relativePath(oldPath, from, err) || !relativePath(newPath, to, err))
        return false;
    return renameat(self.__handle, from.c_str(), target.__handle, to.c_str()) == 0 || fail(err);
}

bool wasi_filesystem_types_method_descriptor_read_directory(
    Descriptor self, wasi_filesystem_types_own_directory_entry_stream_t *ret, Error *err) {
    DIR *directory = opendirat(self.__handle, ".");
    if (!directory)
        return fail(err);
    ret->__handle = reinterpret_cast<intptr_t>(directory);
    return true;
}

bool wasi_filesystem_types_method_directory_entry_stream_read_directory_entry(
    wasi_filesystem_types_borrow_directory_entry_stream_t self,
    wasi_filesystem_types_option_directory_entry_t *ret, Error *err) {
    *ret = {};
    for (;;) {
        errno = 0;
        dirent *entry = readdir(reinterpret_cast<DIR *>(self.__handle));
        if (!entry)
            return !errno || fail(err);
        if (!strcmp(entry->d_name, ".") || !strcmp(entry->d_name, ".."))
            continue;
        ret->is_some = true;
        ret->val.type = fileType(entry->d_type);
        plugin_string_dup(&ret->val.name, entry->d_name);
        return true;
    }
}

void wasi_filesystem_types_directory_entry_stream_drop_own(
    wasi_filesystem_types_own_directory_entry_stream_t handle) {
    closedir(reinterpret_cast<DIR *>(handle.__handle));
}
#endif
