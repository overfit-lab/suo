import sys, os, json, hashlib, stat, re, signal, subprocess, threading, codecs, base64

# Mirror packages/policy/paths.ts (credentialPath) and packages/contracts/workspace.ts (invalidPathCharacters).
SAFE_ENV_TEMPLATE = re.compile(r'(?:^|[\\/])\.env\.(?:example|sample|template|dist|schema)$', re.I)
PUBLIC_KEY_SUFFIX = re.compile(r'(?:^|[\\/])id_(?:rsa|dsa|ed25519|ecdsa)\.pub$', re.I)
CREDENTIAL_DIR = re.compile(r'(?:^|[\\/])\.(?:ssh|aws|gnupg|kube|azure)(?:[\\/]|$)', re.I)
CREDENTIAL_FILE = re.compile(
    r'(?:^|[\\/=:])(?:\.(?:env(?:\.[\w-]+)?|netrc|git-credentials|harness_env|pypirc|npmrc|credentials\.json)|'
    r'id_(?:rsa|dsa|ed25519|ecdsa)(?:\.(?!pub\b)[\w-]+)?|'
    r'(?:credentials|secrets?)\.(?:json|ya?ml|toml|ini|cfg|conf|env|txt|xml|plist|properties)|'
    r'[^\\/]+\.(?:key|pem|pfx|p12|kdbx|env)|\.codex[\\/]auth\.json|gh[\\/]hosts\.yml|\.docker[\\/]config\.json)'
    r'(?:$|[\s"\'`),;])',
    re.I,
)
INVALID = re.compile(r'[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]')
MAX_FILE_BYTES = 2_000_000
MAX_OUTPUT_BYTES = 8_000_000
OUTPUT_TAIL_BYTES = 65_536
LOCK = threading.Lock()
RUNNING = {}


def is_credential(path):
    if not path:
        return False
    if SAFE_ENV_TEMPLATE.search(path) or PUBLIC_KEY_SUFFIX.search(path):
        return False
    return bool(CREDENTIAL_DIR.search(path) or CREDENTIAL_FILE.search(path))


def contains_path(parent, target):
    try:
        rel = os.path.relpath(target, parent)
    except ValueError:
        return False
    return rel == "." or (not rel.startswith("..") and not os.path.isabs(rel))


class Failure(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.message = message
        self.status = status


def fail(message, status=400):
    raise Failure(message, status)


def check_rel(rel):
    if not isinstance(rel, str):
        fail("只接受工作区相对路径")
    if rel == ".":
        return []
    if rel.startswith("/") or "\\" in rel or ":" in rel or INVALID.search(rel):
        fail("只接受工作区相对路径")
    parts = rel.split("/")
    for part in parts:
        if not part or part in (".", "..") or part.endswith(" "):
            fail("工作区相对路径无效", 403)
    if is_credential(rel):
        fail("禁止访问凭据文件", 403)
    return parts


def resolve_path(root, rel, create=False):
    parts = check_rel(rel)
    real_root = os.path.realpath(root)
    target = os.path.join(root, *parts) if parts else root
    real_target = os.path.realpath(target)
    if not contains_path(real_root, real_target):
        fail("符号链接越出工作区边界", 403)
    if is_credential(real_target):
        fail("禁止访问凭据文件", 403)
    if create:
        parent = os.path.dirname(target)
        real_parent = os.path.realpath(parent)
        if not contains_path(real_root, real_parent):
            fail("符号链接越出工作区边界", 403)
        os.makedirs(parent, exist_ok=True)
    return target


def skill_root(root):
    folder = resolve_path(root, ".agents/skills")
    try:
        if not stat.S_ISDIR(os.stat(folder).st_mode):
            fail("工作区技能目录不可用", 403)
    except OSError:
        fail("工作区技能目录不可用", 403)
    return folder


def skill_folders(root):
    try:
        folder = skill_root(root)
    except Failure:
        return []
    return [entry["name"] for entry in readdir_path(folder, ".") if entry["folder"]]


def read_file(root, rel, limit=None):
    path = resolve_path(root, rel)
    flags = os.O_RDONLY | getattr(os, "O_NONBLOCK", 0)
    try:
        fd = os.open(path, flags)
    except FileNotFoundError:
        fail("路径不存在", 404)
    except OSError:
        fail("路径不存在或无法读取", 403)
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_size > MAX_FILE_BYTES:
            fail("只支持 2 MB 以内的普通文本文件")
        chunks = []
        remaining = limit if limit is not None else MAX_FILE_BYTES + 1
        while remaining > 0:
            chunk = os.read(fd, min(remaining, 262144))
            if not chunk:
                break
            chunks.append(chunk)
            remaining -= len(chunk)
        data = b"".join(chunks)
        if len(data) > MAX_FILE_BYTES:
            fail("只支持 2 MB 以内的普通文本文件")
        if b"\0" in data:
            fail("不支持二进制文件")
        try:
            content = codecs.getincrementaldecoder("utf-8")().decode(data, final=len(data) >= st.st_size)
        except UnicodeDecodeError:
            fail("不支持二进制文件")
        return {
            "content": content,
            "hash": hashlib.sha256(data).hexdigest(),
            "bytes": len(data),
            "mode": stat.S_IMODE(st.st_mode),
        }
    finally:
        os.close(fd)


def read_bytes(root, rel):
    path = resolve_path(root, rel)
    flags = os.O_RDONLY | getattr(os, "O_NONBLOCK", 0)
    try:
        fd = os.open(path, flags)
    except FileNotFoundError:
        fail("路径不存在", 404)
    except OSError:
        fail("路径不存在或无法读取", 403)
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_size > MAX_FILE_BYTES:
            fail("只支持 2 MB 以内的普通文件")
        chunks = []
        remaining = MAX_FILE_BYTES + 1
        while remaining > 0:
            chunk = os.read(fd, min(remaining, 262144))
            if not chunk:
                break
            chunks.append(chunk)
            remaining -= len(chunk)
        data = b"".join(chunks)
        if len(data) > MAX_FILE_BYTES:
            fail("只支持 2 MB 以内的普通文件")
        return {
            "data": base64.b64encode(data).decode("ascii"),
            "bytes": len(data),
            "mtimeMs": st.st_mtime * 1000,
        }
    finally:
        os.close(fd)


def inspect(folder):
    if not isinstance(folder, str) or not folder.startswith("/") or folder == "/" or INVALID.search(folder):
        fail("请填写 SSH 主机上的独立目录绝对路径", 403)
    if is_credential(folder):
        fail("该目录受保护，请选择独立的工作目录", 403)
    try:
        directory = os.path.realpath(folder)
    except OSError:
        fail("请检查目录是否存在且可访问")
    if directory == "/" or INVALID.search(directory) or is_credential(directory):
        fail("该目录受保护，请选择独立的工作目录", 403)
    home = os.path.realpath(os.path.expanduser("~"))
    if directory == home or home.startswith(directory.rstrip("/") + "/"):
        fail("该目录受保护，请选择独立的工作目录", 403)
    try:
        st = os.stat(directory)
    except OSError:
        fail("请检查目录是否存在且可访问")
    if not stat.S_ISDIR(st.st_mode):
        fail("请选择一个目录")
    return {"directory": directory, "dev": st.st_dev, "ino": st.st_ino}


def lstat_path(root, rel):
    parts = check_rel(rel)
    path = os.path.join(root, *parts) if parts else root
    try:
        lst = os.lstat(path)
    except OSError:
        return {"exists": False, "directory": False, "file": False, "symlink": False, "nlink": 0, "size": 0, "mtimeMs": 0}
    is_link = stat.S_ISLNK(lst.st_mode)
    target = lst
    if is_link:
        try:
            target = os.stat(path)
        except OSError:
            target = lst
    return {
        "exists": True,
        "directory": stat.S_ISDIR(target.st_mode),
        "file": stat.S_ISREG(target.st_mode),
        "symlink": is_link,
        "nlink": lst.st_nlink,
        "size": target.st_size,
        "mtimeMs": target.st_mtime * 1000,
    }


def readdir_path(root, rel):
    path = resolve_path(root, rel)
    real_root = os.path.realpath(root)
    try:
        if not stat.S_ISDIR(os.stat(path).st_mode):
            fail("路径不是目录", 400)
    except OSError:
        fail("路径不存在或无法读取", 403)
    items = []
    try:
        with os.scandir(path) as handle:
            for entry in handle:
                try:
                    if entry.is_symlink():
                        real = os.path.realpath(entry.path)
                        if not contains_path(real_root, real) or is_credential(real):
                            continue
                        st = os.stat(entry.path)
                        if stat.S_ISDIR(st.st_mode):
                            items.append({"name": entry.name, "folder": True})
                        elif stat.S_ISREG(st.st_mode):
                            items.append({"name": entry.name, "folder": False})
                    elif entry.is_dir(follow_symlinks=False):
                        items.append({"name": entry.name, "folder": True})
                    elif entry.is_file(follow_symlinks=False):
                        items.append({"name": entry.name, "folder": False})
                except OSError:
                    continue
    except OSError:
        fail("路径不存在或无法读取", 403)
    return items


def write_file(root, rel, content, prior):
    if not isinstance(content, str):
        fail("文件内容无效")
    data = content.encode("utf-8")
    if len(data) > MAX_FILE_BYTES or b"\0" in data:
        fail("文件过大或包含二进制数据")
    path = resolve_path(root, rel, True)
    parent = os.path.dirname(path)
    mode = 0o666
    explicit_mode = isinstance(prior, dict) and isinstance(prior.get("mode"), int)
    if explicit_mode:
        mode = prior["mode"] & 0o777
    tmp = os.path.join(parent, ".suo_" + hashlib.sha256(os.urandom(16)).hexdigest()[:20])
    try:
        fd = os.open(tmp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, mode)
        try:
            view = memoryview(data)
            while view:
                written = os.write(fd, view)
                view = view[written:]
            os.fsync(fd)
        finally:
            os.close(fd)
        if explicit_mode:
            os.chmod(tmp, mode)
        if isinstance(prior, dict):
            current = read_file(root, rel)
            if current["hash"] != prior.get("hash"):
                fail("文件已变更，请重新读取", 409)
            os.replace(tmp, path)
        else:
            try:
                os.link(tmp, path)
            except FileExistsError:
                fail("文件已存在，请先读取并提供 hash", 409)
            except OSError:
                fail("路径不存在或类型不允许", 403)
    finally:
        try:
            os.unlink(tmp)
        except OSError:
            pass
    return {"hash": hashlib.sha256(data).hexdigest(), "bytes": len(data)}


def kill_group(proc):
    try:
        os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
    except OSError:
        try:
            proc.kill()
        except OSError:
            pass


def exec_command(params):
    root = params.get("root")
    command = params.get("command")
    timeout = params.get("timeout", 60)
    token = params.get("token")
    if not isinstance(root, str) or not os.path.isdir(root):
        fail("工作区目录不存在", 403)
    if not isinstance(command, str) or not command.strip():
        fail("请填写命令")
    env = os.environ.copy()
    env.setdefault("LANG", "C.UTF-8")
    try:
        argv = params.get("argv") or ["bash", "--noprofile", "--norc", "-c", command]
        proc = subprocess.Popen(
            argv,
            cwd=root,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
    except OSError as error:
        return {"status": "failed", "exitCode": None, "output": str(error), "truncated": False}
    state = {"status": "running", "cancelled": False}
    RUNNING[token] = {"state": state, "proc": proc}
    buf = bytearray()
    size = [0]
    extra_truncated = [False]

    def reader():
        while True:
            try:
                chunk = proc.stdout.read(65536)
            except (OSError, ValueError):
                break
            if not chunk:
                break
            if state["status"] == "output_limit":
                continue
            size[0] += len(chunk)
            if size[0] > MAX_OUTPUT_BYTES:
                state["status"] = "output_limit"
                kill_group(proc)
                continue
            buf.extend(chunk)
            if len(buf) > OUTPUT_TAIL_BYTES:
                del buf[: len(buf) - OUTPUT_TAIL_BYTES]
                extra_truncated[0] = True

    thread = threading.Thread(target=reader, daemon=True)
    thread.start()
    try:
        try:
            proc.wait(timeout=float(timeout) if timeout else None)
        except subprocess.TimeoutExpired:
            if state["status"] == "running":
                state["status"] = "timeout"
            kill_group(proc)
            try:
                proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                kill_group(proc)
        thread.join(timeout=1)
    finally:
        RUNNING.pop(token, None)
    status = state["status"]
    code = proc.returncode
    if status == "running":
        status = "completed" if code == 0 else "failed"
    exit_code = None if code is not None and code < 0 else code
    output = buf.decode("utf-8", errors="replace")
    return {
        "status": status,
        "exitCode": exit_code,
        "output": output,
        "truncated": extra_truncated[0],
    }


def cancel(params):
    token = params.get("token")
    entry = RUNNING.get(token)
    if entry:
        entry["state"]["cancelled"] = True
        entry["state"]["status"] = "cancelled"
        kill_group(entry["proc"])
    return {"ok": True}


HANDLERS = {
    "hello": lambda p: {"version": 1, "python": sys.version.split()[0]},
    "inspect": lambda p: inspect(p.get("folder")),
    "lstat": lambda p: lstat_path(p.get("root"), p.get("rel")),
    "read": lambda p: read_file(p.get("root"), p.get("rel")),
    "read_bytes": lambda p: read_bytes(p.get("root"), p.get("rel")),
    "skill_folders": lambda p: skill_folders(p.get("root")),
    "read_skill": lambda p: read_file(skill_root(p["root"]), p["rel"], p.get("limit"))["content"],
    "write": lambda p: write_file(p.get("root"), p.get("rel"), p.get("content"), p.get("prior")),
    "readdir": lambda p: readdir_path(p.get("root"), p.get("rel")),
    "cancel": cancel,
}


def send(payload):
    with LOCK:
        sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
        sys.stdout.flush()


def handle(req):
    ident = req.get("id")
    op = req.get("op")
    params = req.get("params") or {}
    try:
        if op == "exec":
            result = exec_command(params)
        else:
            handler = HANDLERS.get(op)
            if not handler:
                fail("远端代理不支持此操作", 400)
            result = handler(params)
        send({"id": ident, "result": result})
    except Failure as error:
        send({"id": ident, "error": {"message": error.message, "status": error.status}})
    except Exception as error:
        send({"id": ident, "error": {"message": "远端代理执行失败: " + str(error), "status": 500}})


def dispatch(req):
    if req.get("op") == "exec":
        thread = threading.Thread(target=handle, args=(req,), daemon=True)
        thread.start()
        return
    handle(req)


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except ValueError:
            continue
        dispatch(req)
    for entry in list(RUNNING.values()):
        entry["state"]["cancelled"] = True
        kill_group(entry["proc"])


if __name__ == "__main__":
    main()
