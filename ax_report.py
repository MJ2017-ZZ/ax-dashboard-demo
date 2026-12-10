# AX 대시보드 연동 파일 (업무 하나 전용)
#
# 이 파일은 내 자동화가 "업무를 처리했다"고 AX 대시보드에 알려 줍니다. 업무 하나(소분류 하나)만 담당합니다.
# 대시보드에서 그 소분류의 '연동하기'로 받으면 아래 네 줄이 이미 채워져 있습니다. 추가 설치는 필요 없습니다(파이썬 3.8 이상).
#
# 쓰는 법
#   1) 이 파일을 내 자동화 스크립트와 같은 폴더에 둡니다.
#   2) 업무를 처리할 때마다 스크립트에서 이렇게 부릅니다. ax_업무 자리에는 이 파일 이름에서 .py를 뺀 것을 씁니다.
#          import ax_업무
#          ax_업무.send(3)      # 이번에 3건 처리했다 (1건이면 send(1))
#      ax_업무.send(1, "Test")   # 시험 전송: 화면에 반짝이기만 하고 실적에는 들어가지 않습니다
#   3) 처음 한 번은 연결 확인(아무것도 저장하지 않음):  python 이_파일.py --check
#
# 성공한 처리만 보냅니다. 대시보드가 꺼져 있어도 내 업무는 멈추지 않습니다(이유만 한 줄 출력).
# AX_KEY는 비밀번호와 같으니 다른 사람에게 알리지 마세요.

AX_URL = "http://127.0.0.1:8000"
AX_KEY = "여기에-키"
AX_TASK = "여기에-업무"
AX_NAME = "여기에-업무-이름"

import json
import os
import sys
import time
import uuid
import urllib.error
import urllib.request

TIMEOUT = 5  # 초. 이 안에 응답이 없으면 실패로 봅니다
RETRIES = 2  # 처음 한 번이 안 되면 더 시도하는 횟수
RETRY_WAIT = 1  # 초. 다시 보내기 전에 쉬는 시간
_PLACEHOLDER_KEY = "여기에-키"
_PLACEHOLDER_TASK = "여기에-업무"


def _usage():
    f = os.path.basename(sys.argv[0]) or "ax_업무.py"
    mod = f[:-3] if f.endswith(".py") else f
    return ("사용법:\n"
            "  python %s --check             저장하지 않고 연결만 확인\n"
            "  python %s <건수> [메시지]     처리한 건수 보내기\n"
            "예:\n"
            "  python %s 3\n"
            "  python %s 1 Test              시험 전송(실적에 안 들어감)\n"
            "  파이썬 안에서는 import %s 뒤 %s.send(3)") % (f, f, f, f, mod, mod)


def _say(text):
    """한 줄 출력. 콘솔이 한글을 못 담아도 프로그램이 죽지 않게 한다."""
    line = "[AX] " + text
    try:
        print(line)
    except Exception:
        try:
            sys.stdout.write(line.encode("ascii", "replace").decode("ascii") + "\n")
        except Exception:
            pass


def _ready():
    """주소·키·업무가 채워져 있는지 본다. 문제가 있으면 안내를 출력하고 False."""
    if not AX_KEY or not AX_TASK or AX_KEY == _PLACEHOLDER_KEY or AX_TASK == _PLACEHOLDER_TASK:
        _say("아직 채워지지 않은 파일입니다. 대시보드에서 소분류의 '연동하기'로 받은 파일을 쓰세요.")
        return False
    try:
        AX_KEY.encode("ascii")
    except UnicodeEncodeError:
        _say("AX_KEY에 영문·숫자가 아닌 글자가 들어 있습니다. 대시보드에서 파일을 다시 받으세요.")
        return False
    if not AX_URL.startswith(("http://", "https://")):
        _say("AX_URL은 http:// 또는 https://로 시작해야 합니다. 현재 값: " + str(AX_URL))
        return False
    return True


def _post(path, body):
    """(상태 코드, 응답 JSON 또는 None). 연결 자체가 안 되면 (None, 오류 설명)."""
    # 사내 프록시를 거치지 않고 바로 보낸다(사내망 주소가 프록시로 빠져 실패하는 일을 막는다)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    request = urllib.request.Request(
        AX_URL.rstrip("/") + path,
        data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json; charset=utf-8", "X-API-Key": AX_KEY},
        method="POST",
    )

    def parse(raw):
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            return None

    try:
        with opener.open(request, timeout=TIMEOUT) as response:
            return response.status, parse(response.read())
    except urllib.error.HTTPError as err:
        return err.code, parse(err.read())
    except Exception as err:  # 연결 거부, 주소 오류, 시간 초과 등
        return None, "%s: %s" % (type(err).__name__, err)


def _detail(data):
    if isinstance(data, dict) and isinstance(data.get("detail"), str):
        return data["detail"]
    return ""


def _explain_failure(status, data):
    """실패 이유를 한 줄로 출력한다. 키는 출력하지 않는다."""
    if status is None:
        _say("대시보드에 연결할 수 없습니다. 주소(%s)가 맞는지, 방화벽이 막고 있지 않은지 확인하세요. (%s)" % (AX_URL, data))
    elif status in (401, 422):
        _say("보내지 못했습니다(%d): %s" % (status, _detail(data) or "서버가 이유를 알려 주지 않았습니다."))
    elif status == 503:
        _say("대시보드가 지금 바쁩니다(503). 잠시 뒤 다시 시도하세요.")
    else:
        _say("대시보드가 예상하지 못한 응답을 보냈습니다(상태 코드 %s). %s" % (status, _detail(data)))


def send(count=1, message="", run_id=None):
    """처리한 건수를 대시보드에 알린다. 성공하면 True, 아니면 이유를 출력하고 False. 예외는 던지지 않는다."""
    return _send(count, message, run_id)[0]


def _send(count, message, run_id):
    """(성공 여부, 서버 응답). send()와 명령줄이 같이 쓴다."""
    try:
        if isinstance(count, bool) or not isinstance(count, int):
            _say("send(건수)처럼 숫자를 넣으세요. 넣은 값: %r" % (count,))
            return False, None
        if not _ready():
            return False, None
        body = {"task": AX_TASK, "count": count, "run_id": run_id or str(uuid.uuid4())}  # 다시 보내도 중복 집계되지 않게 같은 run_id를 쓴다
        if message:
            body["message"] = message
        for attempt in range(RETRIES + 1):
            status, data = _post("/api/events", body)
            if status == 200:
                return True, data
            if (status is None or status == 503) and attempt < RETRIES:
                time.sleep(RETRY_WAIT)
                continue
            _explain_failure(status, data)
            return False, None
        return False, None
    except Exception as err:  # 어떤 경우에도 본 업무를 멈추지 않는다
        _say("보내는 중 예상하지 못한 오류가 났습니다: %s" % err)
        return False, None


def check():
    """저장하지 않고 주소·키·업무가 맞는지만 확인한다. 성공하면 True."""
    try:
        if not _ready():
            return False
        status, data = _post("/api/events?dry_run=true", {"task": AX_TASK})
        if status != 200 or not isinstance(data, dict):
            _explain_failure(status, data)
            return False
        _say("연결 확인됨: %s > %s > %s > %s" % (data.get("group"), data.get("major"), data.get("middle"),
                                               data.get("minor") or AX_TASK))
        if not data.get("known_task"):
            _say("이 업무(%s)는 대시보드에 아직 없습니다. 처음 보낼 때 새로 만들어집니다." % AX_TASK)
        return True
    except Exception as err:
        _say("확인하는 중 예상하지 못한 오류가 났습니다: %s" % err)
        return False


def main(argv):
    try:
        sys.stdout.reconfigure(errors="replace")  # 콘솔이 한글을 못 담아도 글자만 깨지고 죽지 않게
    except Exception:
        pass
    if argv and argv[0] in ("-h", "--help"):
        _say(_usage())
        return 0
    if argv == ["--check"]:
        return 0 if check() else 1
    if not argv or argv[0].startswith("-") or len(argv) > 2:
        _say(_usage())
        return 1
    try:
        count = int(argv[0])
    except ValueError:
        _say("건수는 숫자여야 합니다. 보낸 값: %s" % argv[0])
        _say(_usage())
        return 1
    ok, data = _send(count, argv[1] if len(argv) > 1 else "", None)
    if ok and isinstance(data, dict) and data.get("test"):
        _say("시험 전송 받음: %s (실적에는 들어가지 않습니다)" % AX_NAME)
    elif ok:
        _say("보냈습니다: %s %d건" % (AX_NAME, count))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
