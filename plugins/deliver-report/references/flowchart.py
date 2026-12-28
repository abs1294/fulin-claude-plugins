# -*- coding: utf-8 -*-
"""交付文件用的流程圖（PNG）。判準見 document-readability.md 鐵則 16。

用法（在產檔腳本裡）：
    import sys; sys.path.insert(0, r'<plugin 根>/references')
    from flowchart import Flowchart
    f = Flowchart(400)                      # 高度；寬固定 2000px，放 17cm 寬約 300dpi，內文字約 9pt
    f.box('a', 10, 100, 400, 150, '收到訂單\n每天一次', 'data')   # 第一行粗體，其餘細字
    f.box('q', 700, 100, 400, 150, '庫存夠嗎？', 'ask')
    f.box('o', 1500, 100, 400, 150, '回覆出貨日', 'out')
    f.go('a', 'q')
    f.go('q', 'o', '夠')
    f.save('flow.png')
看樣張：python flowchart.py <輸出.png>

save() 會先檢查，不合格就丟 ValueError、不寫檔：字超出方塊、方塊重疊、超出畫布、
線穿過方塊、線或別的文字壓到標題與線上標籤、線上標籤蓋住自己的箭頭。
線與線交叉、箭頭方向對不對、內容對不對，程式判不了：每張圖都要打開看過。
"""
import math
import os
import sys

from PIL import Image, ImageDraw, ImageFont

WIDTH = 2000
LINE_H = 50
GAP = 10  # 線與文字至少留這麼多 px，只差 1px 看起來就是黏住
# 種類：底色、框色。全文同一種顏色只代表一種意思，第一張圖的圖說要寫圖例。
KIND = {
    'data': ('#F1F2F4', '#8A929C'),  # 資料
    'do': ('#E3EAF3', '#1F3A5F'),    # 處理
    'ask': ('#FFF3D6', '#B7791F'),   # 判斷
    'out': ('#E2F2E6', '#2F7D46'),   # 結果
    'off': ('#FFFFFF', '#9AA1A9'),   # 不在範圍、沒有接上（虛線框）
}
LINE, LABEL, NOTE, TEXT = '#4A5563', '#8A4B08', '#1F3A5F', '#1B2430'

# （一般, 粗體）依序找，每項是（路徑, 字型集索引）
FONTS = [
    (('C:/Windows/Fonts/msjh.ttc', 0), ('C:/Windows/Fonts/msjhbd.ttc', 0)),
    (('/System/Library/Fonts/STHeiti Light.ttc', 0), ('/System/Library/Fonts/STHeiti Medium.ttc', 0)),
    (('/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', 3),
     ('/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc', 3)),
]


def _fonts():
    for (reg, ri), (bold, bi) in FONTS:
        if os.path.exists(reg) and os.path.exists(bold):
            return ImageFont.truetype(reg, 34, index=ri), ImageFont.truetype(bold, 38, index=bi)
    raise RuntimeError('找不到中文字型，請在 FONTS 加上本機的字型路徑（不可退回預設字型，中文會變方框）')


def _hit(rect, a, b, pad=0):
    """水平、垂直或斜線段有沒有進到矩形內部。"""
    x0, y0, x1, y1 = rect[0] - pad, rect[1] - pad, rect[2] + pad, rect[3] + pad
    t0, t1 = 0.0, 1.0
    dx, dy = b[0] - a[0], b[1] - a[1]
    for p, q in ((-dx, a[0] - x0), (dx, x1 - a[0]), (-dy, a[1] - y0), (dy, y1 - a[1])):
        if p == 0:
            if q <= 0:
                return False
        elif p < 0:
            t0 = max(t0, q / p)
        else:
            t1 = min(t1, q / p)
    return t1 - t0 > 1e-6


def _overlap(a, b):
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


class Flowchart:
    def __init__(self, height):
        self.small, self.bold = _fonts()
        self.im = Image.new('RGB', (WIDTH, height), 'white')
        self.d = ImageDraw.Draw(self.im)
        self.boxes = {}   # 名稱 -> 矩形
        self.lines = []   # (線編號, 起點, 終點)
        self.texts = []   # (文字, 矩形, 所屬線編號或 None)
        self.heads = []   # 箭頭外框
        self.errors = []
        self._n = 0

    def box(self, name, x, y, w, h, text, kind='do'):
        """方塊。text 用 \\n 換行，第一行粗體。"""
        fill, edge = KIND[kind]
        if name in self.boxes:
            raise ValueError('方塊名稱重複：' + name)
        r = (x, y, x + w, y + h)
        if kind == 'off':
            c = [(x, y), (x + w, y), (x + w, y + h), (x, y + h), (x, y)]
            for a, b in zip(c, c[1:]):
                self._dash(a, b)
        else:
            self.d.rounded_rectangle(r, 18, fill=fill, outline=edge, width=4)
        rows = text.split('\n')
        if len(rows) * LINE_H > h - 12:
            self.errors.append('字比方塊高：' + rows[0])
        ty = y + (h - len(rows) * LINE_H) / 2 + LINE_H / 2
        for i, row in enumerate(rows):
            f = self.small if i else self.bold
            if self.d.textlength(row, font=f) > w - 20:
                self.errors.append('字比方塊寬：' + row)
            self.d.text((x + w / 2, ty), row, font=f, fill=TEXT, anchor='mm')
            ty += LINE_H
        self.boxes[name] = r

    def pt(self, name, side):
        """方塊某一邊的中點，side 為 l／r／t／b。"""
        x0, y0, x1, y1 = self.boxes[name]
        return {'l': (x0, (y0 + y1) / 2), 'r': (x1, (y0 + y1) / 2),
                't': ((x0 + x1) / 2, y0), 'b': ((x0 + x1) / 2, y1)}[side]

    def _dash(self, a, b):
        n, s = math.dist(a, b), 0
        while s < n:
            e = min(s + 16, n)
            q = [(a[0] + (b[0] - a[0]) * t / n, a[1] + (b[1] - a[1]) * t / n) for t in (s, e)]
            self.d.line(q, fill=KIND['off'][1], width=4)
            s += 28

    def line(self, pts, label=None, at=None, dashed=False, arrow=True):
        """折線。pts 至少兩點；label 預設放最後一段中間，at 可指定位置。"""
        self._n += 1
        for a, b in zip(pts, pts[1:]):
            self.lines.append((self._n, a, b))
            if dashed:
                self._dash(a, b)
            else:
                self.d.line([a, b], fill=LINE, width=5)
        (ax, ay), (bx, by) = pts[-2:]
        if arrow:
            t = math.atan2(by - ay, bx - ax)
            tri = [(bx, by)] + [(bx - 24 * math.cos(t + s), by - 24 * math.sin(t + s)) for s in (.42, -.42)]
            self.d.polygon(tri, fill=KIND['off'][1] if dashed else LINE)
            xs, ys = [q[0] for q in tri], [q[1] for q in tri]
            self.heads.append((min(xs), min(ys), max(xs), max(ys)))
        if label:
            x, y = at or ((ax + bx) / 2, (ay + by) / 2)
            w = self.d.textlength(label, font=self.small)
            r = (x - w / 2 - 6, y - 24, x + w / 2 + 6, y + 24)
            self.d.rectangle(r, fill='white')
            self.d.text((x, y), label, font=self.small, fill=LABEL, anchor='mm')
            self.texts.append((label, r, self._n))

    def go(self, a, b, label=None, sa='r', sb='l', dashed=False, at=None):
        """從方塊 a 的 sa 邊直連方塊 b 的 sb 邊。"""
        self.line([self.pt(a, sa), self.pt(b, sb)], label, at, dashed)

    def note(self, x, y, text):
        """方塊外的標題（例如泳道名稱），x 為左緣、y 為垂直中心。"""
        w = self.d.textlength(text, font=self.bold)
        self.d.text((x, y), text, font=self.bold, fill=NOTE, anchor='lm')
        self.texts.append((text, (x, y - 24, x + w, y + 24), None))

    def check(self):
        e = list(self.errors)
        size = (0, 0, WIDTH, self.im.height)

        def out(r):
            return r[0] < size[0] or r[1] < size[1] or r[2] > size[2] or r[3] > size[3]
        items = list(self.boxes.items())
        for i, (n, r) in enumerate(items):
            if out(r):
                e.append('方塊超出畫布：' + n)
            e += ['方塊重疊：%s、%s' % (n, m) for m, q in items[i + 1:] if _overlap(r, q)]
            # 內縮 1px：線的端點剛好落在邊上不算穿過
            e += ['線穿過方塊：' + n for _, a, b in self.lines if _hit(r, a, b, -1)]
            e += ['文字壓到方塊：%s、%s' % (t, n) for t, q, _ in self.texts if _overlap(r, q)]
        for _, a, b in self.lines:
            if out((min(a[0], b[0]), min(a[1], b[1]), max(a[0], b[0]), max(a[1], b[1]))):
                e.append('線超出畫布：%s 到 %s' % (a, b))
        for i, (t, r, own) in enumerate(self.texts):
            if out(r):
                e.append('文字超出畫布：' + t)
            e += ['線壓到文字：' + t for n, a, b in self.lines if n != own and _hit(r, a, b, GAP)]
            e += ['文字蓋住箭頭：' + t for q in self.heads if _overlap(r, q)]
            e += ['文字互相壓到：%s、%s' % (t, u) for u, q, _ in self.texts[i + 1:] if _overlap(r, q)]
        return list(dict.fromkeys(e))

    def save(self, path):
        e = self.check()
        if e:
            raise ValueError('流程圖不合格，沒有寫檔：\n- ' + '\n- '.join(e))
        self.im.save(path, dpi=(300, 300))


def demo(path):
    f = Flowchart(480)
    f.box('a', 10, 40, 380, 150, '收到訂單\n每天一次', 'data')
    f.box('b', 500, 40, 380, 150, '查當天庫存', 'do')
    f.box('q', 990, 40, 380, 150, '庫存夠嗎？', 'ask')
    f.box('o', 1560, 40, 420, 150, '回覆出貨日', 'out')
    f.box('w', 960, 310, 440, 150, '排進等待名單\n明天再查一次', 'do')
    f.go('a', 'b')
    f.go('b', 'q')
    f.go('q', 'o', '夠')
    f.go('q', 'w', '不夠', 'b', 't')
    f.line([f.pt('w', 'l'), (690, 385), f.pt('b', 'b')])
    f.save(path)


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit('用法：python flowchart.py <輸出.png>')
    demo(sys.argv[1])
    print('已輸出樣張：' + sys.argv[1])
