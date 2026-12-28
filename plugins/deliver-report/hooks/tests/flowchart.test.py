#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""references/flowchart.py 回歸測試：樣張產得出來，每一種不合格都要擋下且不寫檔。

由來：第一次手刻流程圖時，箭頭壓到泳道標題，程式沒抓到、看圖才發現。
跑法：python flowchart.test.py
"""
import os
import subprocess
import sys
import tempfile
import unittest

REF = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'references')
sys.path.insert(0, REF)
from flowchart import Flowchart  # noqa: E402
from PIL import Image  # noqa: E402


def base():
    f = Flowchart(500)
    f.box('a', 10, 100, 300, 150, '甲')
    f.box('b', 1000, 100, 300, 150, '乙')
    return f


class T(unittest.TestCase):
    def bad(self, f, word):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, 'x.png')
            with self.assertRaises(ValueError) as c:
                f.save(p)
            self.assertIn(word, str(c.exception))
            self.assertFalse(os.path.exists(p), '不合格卻寫了檔')

    def test_demo(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, 'demo.png')
            r = subprocess.run([sys.executable, os.path.join(REF, 'flowchart.py'), p], capture_output=True)
            self.assertEqual(r.returncode, 0, r.stderr)
            with Image.open(p) as im:
                self.assertEqual(im.size, (2000, 480))

    def test_good(self):
        f = base()
        f.go('a', 'b', '是')
        f.note(10, 50, '標題')
        self.assertEqual(f.check(), [])

    def test_text_too_wide(self):
        f = base()
        f.box('c', 10, 300, 100, 150, '這行字放不下')
        self.bad(f, '字比方塊寬')

    def test_text_too_tall(self):
        f = base()
        f.box('c', 10, 300, 300, 100, '一\n二\n三')
        self.bad(f, '字比方塊高')

    def test_box_overlap(self):
        f = base()
        f.box('c', 200, 200, 300, 150, '丙')
        self.bad(f, '方塊重疊')

    def test_box_outside(self):
        f = base()
        f.box('c', 1800, 300, 300, 150, '丙')
        self.bad(f, '方塊超出畫布')

    def test_line_outside(self):
        f = base()
        f.line([f.pt('a', 'b'), (160, 600)])
        self.bad(f, '線超出畫布')

    def test_line_through_box(self):
        f = base()
        f.box('c', 500, 100, 300, 150, '丙')
        f.go('a', 'b')
        self.bad(f, '線穿過方塊：c')

    def test_line_over_note(self):
        f = base()
        f.note(500, 175, '泳道標題')
        f.go('a', 'b')
        self.bad(f, '線壓到文字')

    def test_line_touching_note(self):
        # 實案：線在標題下緣 1px，沒有重疊但看起來壓到
        f = base()
        f.note(500, 150, '泳道標題')
        f.go('a', 'b')
        self.bad(f, '線壓到文字')

    def test_line_over_other_label(self):
        f = base()
        f.go('a', 'b', '是')
        f.line([(655, 20), (655, 400)])
        self.bad(f, '線壓到文字')

    def test_label_on_box(self):
        f = base()
        f.go('a', 'b', '是', at=(290, 175))
        self.bad(f, '文字壓到方塊')

    def test_label_covers_own_arrow(self):
        # 方塊間距太短時，標籤白底會把自己那條線的箭頭蓋掉
        f = Flowchart(300)
        f.box('a', 10, 50, 300, 150, '甲')
        f.box('b', 410, 50, 300, 150, '乙')
        f.go('a', 'b', '不足')
        self.bad(f, '文字蓋住箭頭')

    def test_texts_overlap(self):
        f = base()
        f.note(400, 400, '標題一')
        f.note(450, 410, '標題二')
        self.bad(f, '文字互相壓到')


if __name__ == '__main__':
    unittest.main()
