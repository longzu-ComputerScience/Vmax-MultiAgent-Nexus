"""Draws the images in this folder. Text becomes outlines, so it looks the same on every computer.

Usage: python docs/images/build.py FONT_FOLDER
Needs: pip install fonttools uharfbuzz
FONT_FOLDER holds Geist.ttf (OFL, github.com/google/fonts, ofl/geist/Geist[wght].ttf).
social-preview.svg is written there too. Its PNG goes into the GitHub settings of the repository.

The mark: three round strokes. Together they are an N, the white one and the blue one are a V.
Two agents stand on the sides, the message crosses in front of them. The diagrams use the same
strokes: a round bar is work, an arrow is a message. White is ChatGPT, green Claude, blue Codex.
"""
import sys
from io import BytesIO
from math import hypot
from pathlib import Path
from xml.sax.saxutils import escape

import uharfbuzz as hb
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

OUT = Path(__file__).parent
DARK = dict(bg='#0a1526', card='#101f36', edge='#223552', ink='#f3f7fd', soft='#a3b4cd',
            chatgpt='#f3f7fd', claude='#2fcf95', codex='#4a94ff', on='#07101e')
LIGHT = dict(DARK, ink='#0b1a30', claude='#12b37c', codex='#2f7df0')


class Face:
    def __init__(self, file, weight):
        font = instantiateVariableFont(TTFont(file), {'wght': weight})
        data = BytesIO()
        font.save(data)
        self.glyphs, self.order, self.units = font.getGlyphSet(), font.getGlyphOrder(), font['head'].unitsPerEm
        self.hb = hb.Font(hb.Face(data.getvalue()))

    def shape(self, text, track=0):
        buf = hb.Buffer()
        buf.add_str(text)
        buf.guess_segment_properties()
        hb.shape(self.hb, buf, {'kern': True, 'liga': False})
        x, out = 0, []
        for info, pos in zip(buf.glyph_infos, buf.glyph_positions):
            out.append((self.order[info.codepoint], x + pos.x_offset, pos.y_offset))
            x += pos.x_advance + track * self.units
        return out, x - track * self.units

    def width(self, text, size, track=0):
        return self.shape(text, track)[1] * size / self.units

    def outline(self, name):
        pen = SVGPathPen(self.glyphs, ntos=lambda v: str(round(v)))
        self.glyphs[name].draw(pen)
        return pen.getCommands()


def strokes(w=20, gap=5.5, soft=1.2):
    """The mark in a 100 box: (left post, bridge, right post). soft rounds the corners of the cuts."""
    foot, top, low = (12, 82), (36.5, 18), (63.5, 82)
    n = hypot(low[0] - top[0], low[1] - top[1])
    ux, uy = (low[0] - top[0]) / n, (low[1] - top[1]) / n
    m = hypot(top[0] - foot[0], top[1] - foot[1])
    vx, vy = (top[0] - foot[0]) / m, (top[1] - foot[1]) / m
    r = w / 2 - soft

    def cut(side):  # where a long side of the post meets the line beside the bridge
        px, py = foot[0] - side * vy * r, foot[1] + side * vx * r
        off = w / 2 + gap + soft
        dist = lambda x, y: (x - top[0]) * uy - (y - top[1]) * ux
        t = (-off - dist(px, py)) / (vx * uy - vy * ux)
        return (px, py), (px + vx * t, py + vy * t)

    (a, b), (d, c) = cut(-1), cut(1)
    turn = lambda p: (100 - p[0], 100 - p[1])
    path = lambda a, b, c, d: (f'M{a[0]:.2f} {a[1]:.2f}L{b[0]:.2f} {b[1]:.2f}L{c[0]:.2f} {c[1]:.2f}L{d[0]:.2f} {d[1]:.2f}'
                               f'A{r:g} {r:g} 0 0 1 {a[0]:.2f} {a[1]:.2f}z')
    return path(a, b, c, d), f'M{top[0]} {top[1]}L{low[0]} {low[1]}', path(*map(turn, (a, b, c, d))), w, 2 * soft


class Svg:
    def __init__(self, w, h, title, desc='', theme=DARK, plate=True):
        self.w, self.h, self.title, self.desc, self.c = w, h, title, desc, theme
        self.defs, self.body, self.heads = {}, [], set()
        if plate:
            self.box(.5, .5, w - 1, h - 1, 'bg', 'edge', 14)

    def add(self, s):
        self.body.append(s)

    def box(self, x, y, w, h, fill='card', edge='edge', r=10, width=1, dash=''):
        c = self.c.get
        self.add(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}" fill="{c(fill, fill)}" stroke="{c(edge, edge)}" stroke-width="{width}"'
                 + (f' stroke-dasharray="{dash}"' if dash else '') + '/>')

    def text(self, x, y, s, size=16, face='text', fill='ink', anchor='start', fit=None, track=0):
        f = FACES[face]
        glyphs, adv = f.shape(s, track)
        k = size / f.units
        width = adv * k
        if fit and width > fit:
            raise SystemExit(f'"{s}" is {width:.0f} wide, room for {fit:.0f}')
        x -= {'start': 0, 'middle': width / 2, 'end': width}[anchor]
        uses = []
        for name, gx, gy in glyphs:
            path = f.outline(name)
            if path:
                key = self.defs.setdefault((face, name), (f'g{len(self.defs)}', path))[0]
                uses.append(f'<use href="#{key}" x="{gx:.0f}"' + (f' y="{gy}"' if gy else '') + '/>')
        self.add(f'<g transform="translate({x:.1f} {y:.1f}) scale({k:.5f} {-k:.5f})" fill="{self.c.get(fill, fill)}">{"".join(uses)}</g>')
        return width

    def mark(self, x, y, size):
        left, bridge, right, w, soft = strokes()
        post = lambda d, c: f'<path d="{d}" fill="{c}" stroke="{c}" stroke-width="{soft}" stroke-linejoin="round"/>'
        self.add(f'<g transform="translate({x:.1f} {y:.1f}) scale({size / 100:.4f})">{post(left, self.c["claude"])}{post(right, self.c["codex"])}'
                 f'<path d="{bridge}" stroke="{self.c["ink"]}" stroke-width="{w}" stroke-linecap="round"/></g>')

    def bar(self, x, x2, y, s, who, dash=False, h=38):
        """A round bar: one agent at work."""
        if dash:
            self.box(x, y, x2 - x, h, 'bg', who, h / 2, 1.75, '5 4')
        else:
            self.box(x, y, x2 - x, h, who, who, h / 2)
        self.text((x + x2) / 2, y + h / 2 + 5.6, s, 16, 'bold', who if dash else 'on', 'middle', x2 - x - 20)

    def way(self, x, y, x2, y2, who, dash=False, both=False):
        """A message. Its color is the sender."""
        self.heads.add(who)
        self.add(f'<path d="M{x:g} {y:g}L{x2:g} {y2:g}" stroke="{self.c[who]}" stroke-width="2.25"' + (' stroke-dasharray="5 4"' if dash else '')
                 + (f' marker-start="url(#{who})"' if both else '') + f' marker-end="url(#{who})"/>')

    def save(self, name, folder=OUT):
        heads = ''.join(f'<marker id="{w}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="11" markerHeight="11" markerUnits="userSpaceOnUse" orient="auto-start-reverse">'
                        f'<path d="M1 1 9 5 1 9z" fill="{self.c[w]}" stroke="{self.c[w]}" stroke-width="1.4" stroke-linejoin="round"/></marker>' for w in sorted(self.heads))
        glyphs = ''.join(f'<path id="{k}" d="{p}"/>' for k, p in self.defs.values())
        svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {self.w} {self.h}" width="{self.w}" height="{self.h}" fill="none" role="img" aria-label="{escape(self.title)}">'
               f'<title>{escape(self.title)}</title>' + (f'<desc>{escape(self.desc)}</desc>' if self.desc else '')
               + f'<defs>{heads}{glyphs}</defs>\n' + '\n'.join(self.body) + '\n</svg>\n')
        (folder / name).write_text(svg, encoding='utf8', newline='\n')
        print(f'{name:20} {len(svg) / 1024:5.1f} KB')


def lockup(svg, x, y, size):
    """Mark and name, y is the middle. Returns the width."""
    d = size * 1.22
    svg.mark(x, y - d / 2, d)
    return d + size * .26 + svg.text(x + d + size * .26, y + size * .355, 'Vmax Nexus', size, 'logo', track=-.035)


def logo(name, theme):
    size = 72
    w = size * 1.48 + FACES['logo'].width('Vmax Nexus', size, -.035)
    svg = Svg(round(w), 88, 'Vmax Nexus', theme=theme, plate=False)
    lockup(svg, 0, 44, size)
    svg.save(name)


def workflows():
    svg = Svg(760, 650, 'Ba cách làm việc với Vmax Nexus',
              'Một: ChatGPT giao việc, Codex làm trọn, ChatGPT xem lại. Hai: ChatGPT giao việc, Claude làm trọn, ChatGPT xem lại. '
              'Ba: Claude nghiên cứu và lập kế hoạch, Codex thực thi. Kết quả về thẳng ChatGPT, hoặc quay lại Claude để làm thêm vòng rồi Claude chốt. '
              'Mỗi mũi tên là một tin nhắn do Nexus chuyển, màu mũi tên là màu của người gửi.')
    H = 38

    def head(x, y, n, title, note):
        svg.text(x, y, n, 21, 'bold', 'soft')
        svg.text(x + 24, y, title, 21, 'bold', track=-.015)
        svg.text(x + 24, y + 25, note, 16, fill='soft')

    def lane(x, x2, y, s, who):
        svg.box(x, y - 9, x2 - x, H + 18, 'card', 'card', 10)
        svg.text(x + 14, y + 24.5, s, 16, 'bold', who)

    def carrier(x, y):
        svg.mark(x + 14, y - 9, 18)
        svg.text(x + 38, y + 5, 'Nexus', 15, fill='soft')

    for x, n, title, note, s, who in ((28, '1', 'Codex làm trọn', 'Chủ yếu là mã, sửa lỗi, kiểm thử', 'Codex', 'codex'),
                                      (396, '2', 'Claude làm trọn', 'Nghiên cứu, viết, giao diện hoặc mã', 'Claude', 'claude')):
        head(x, 48, n, title, note)
        a, b = 106, 218
        lane(x, x + 336, a, 'ChatGPT', 'chatgpt')
        lane(x, x + 336, b, s, who)
        carrier(x, (a + b + H) / 2)
        svg.bar(x + 108, x + 204, a, 'giao việc', 'chatgpt')
        svg.bar(x + 240, x + 326, a, 'xem lại', 'chatgpt')
        svg.bar(x + 158, x + 290, b, 'làm trọn việc', who)
        svg.way(x + 181, a + H + 4, x + 181, b - 5, 'chatgpt')
        svg.way(x + 267, b - 4, x + 267, a + H + 5, who)
        svg.text(x + 171, (a + b + H) / 2 + 5, 'yêu cầu', 15, fill='soft', anchor='end')
        svg.text(x + 257, (a + b + H) / 2 + 5, 'kết quả', 15, fill='soft', anchor='end')

    head(28, 324, '3', 'Claude lập kế hoạch, Codex thực thi', 'Mỗi vòng, Claude chọn: kết quả về thẳng ChatGPT hay quay lại Claude')
    a, b, c = 382, 478, 574
    for y, s, who in ((a, 'ChatGPT', 'chatgpt'), (b, 'Claude', 'claude'), (c, 'Codex', 'codex')):
        lane(28, 732, y, s, who)
    p, q = (a + b + H) / 2, (b + c + H) / 2
    carrier(28, p)
    carrier(28, q)
    svg.bar(136, 232, a, 'giao việc', 'chatgpt')
    svg.bar(186, 390, b, 'nghiên cứu, kế hoạch', 'claude')
    svg.bar(338, 630, c, 'thực thi, kiểm thử', 'codex')
    svg.bar(436, 572, b, 'xem kết quả', 'claude', dash=True)
    svg.bar(488, 722, a, 'xem lại', 'chatgpt')
    svg.way(209, a + H + 4, 209, b - 5, 'chatgpt')
    svg.text(219, p + 5, 'yêu cầu', 15, fill='soft')
    svg.way(361, b + H + 4, 361, c - 5, 'claude')
    svg.text(351, q + 5, 'kế hoạch', 15, fill='soft', anchor='end')
    svg.way(456, b + H + 4, 456, c - 5, 'claude', dash=True)
    svg.way(552, c - 4, 552, b + H + 5, 'codex', dash=True)
    svg.text(504, q + 5, 'thêm vòng', 15, fill='soft', anchor='middle')
    svg.way(530, b - 4, 530, a + H + 5, 'claude', dash=True)
    svg.text(520, p + 5, 'Claude chốt', 15, fill='soft', anchor='end')
    svg.way(604, c - 4, 604, a + H + 5, 'codex')
    svg.text(614, q + 5, 'về thẳng', 15, fill='soft')
    svg.save('workflows.svg')


def architecture():
    svg = Svg(760, 468, 'Kiến trúc Vmax Nexus',
              'ChatGPT kết nối đến máy của bạn qua Desktop Commander. Trên máy, Nexus chuyển nguyên văn tin nhắn đến Claude Code hoặc Codex và mang câu trả lời về. '
              'Phiên đang mở trong VS Code nhận tin ngay trong cửa sổ, qua vmax-bridge với Claude và hàng đợi gốc với Codex. Phiên không mở thì chạy ở nền. '
              'Nexus không gọi model, không thêm luật, không đổi quyền.')
    mid = 246
    svg.box(24, mid - 48, 136, 96, 'card', 'chatgpt', 20, 1.75)
    svg.text(92, mid - 4, 'ChatGPT', 20, 'bold', 'chatgpt', 'middle', track=-.015)
    svg.text(92, mid + 22, 'giao và xem lại', 16, fill='soft', anchor='middle')

    svg.box(264, 24.5, 472, 419, 'none', 'edge', 16, 1.25)
    svg.text(284, 54, 'Máy của bạn', 16, fill='soft')
    svg.way(166, mid, 276, mid, 'chatgpt', both=True)
    svg.text(212, mid - 14, 'Desktop', 15, fill='soft', anchor='middle')
    svg.text(212, mid + 25, 'Commander', 15, fill='soft', anchor='middle')

    svg.box(282, 72, 172, 348, 'card', 'edge', 20, 1.25)
    svg.mark(336, 98, 64)
    svg.text(368, 193, 'Vmax Nexus', 20, 'bold', anchor='middle', track=-.015)
    for i, s in enumerate(('chuyển nguyên văn', 'giữ phiên, hàng đợi', 'lưu lịch sử')):
        svg.text(368, 226 + i * 24, s, 16, anchor='middle', fit=152)
    svg.add(f'<path d="M314 304H422" stroke="{DARK["edge"]}" stroke-width="1.25"/>')
    for i, s in enumerate(('không gọi model', 'không thêm luật', 'không đổi quyền')):
        svg.text(368, 340 + i * 24, s, 16, fill='soft', anchor='middle')

    for y, s, who, via in ((72, 'Claude Code', 'claude', 'qua vmax-bridge'), (256, 'Codex', 'codex', 'qua hàng đợi gốc')):
        svg.box(524, y, 192, 164, 'card', who, 20, 1.75)
        svg.text(544, y + 34, s, 20, 'bold', who, track=-.015)
        svg.text(544, y + 65, 'Đang mở ở VS Code', 16, fit=156)
        svg.text(544, y + 86, via, 15, fill='soft')
        svg.add(f'<path d="M544 {y + 101}H696" stroke="{DARK["edge"]}" stroke-width="1.25"/>')
        svg.text(544, y + 126, 'Không mở cửa sổ', 16)
        svg.text(544, y + 147, 'chạy ở nền', 15, fill='soft')
        svg.way(460, y + 70, 518, y + 70, who, both=True)
        svg.way(460, y + 131, 518, y + 131, who, dash=True, both=True)
    svg.save('architecture.svg')


if __name__ == '__main__':
    fonts = Path(sys.argv[1])
    FACES = {k: Face(fonts / 'Geist.ttf', w) for k, w in (('text', 430), ('bold', 600), ('logo', 620))}
    logo('logo-dark.svg', DARK)
    logo('logo-light.svg', LIGHT)
    workflows()
    architecture()
    svg = Svg(1280, 640, 'Vmax Nexus', plate=False)
    svg.add(f'<path d="M0 0H1280V640H0z" fill="{DARK["bg"]}"/>')
    lockup(svg, (1280 - 132 * 1.48 - FACES['logo'].width('Vmax Nexus', 132, -.035)) / 2, 276, 132)
    svg.text(640, 440, 'Automate communication, not agent intelligence.', 36, fill='soft', anchor='middle')
    svg.save('social-preview.svg', fonts)
