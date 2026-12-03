# __FEATURE__：測試資料夾（qa-flow.sh scaffold 骨架）。Page Object 由這裡 re-export，測試檔寫 `from .page import __CLASS__`。
from .page import __CLASS__  # noqa: F401
