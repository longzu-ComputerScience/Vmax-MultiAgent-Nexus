"""Draws the images in this folder. Text becomes outlines, so it looks the same on every computer.

Usage: python docs/images/build.py FONT_FOLDER
Needs: pip install fonttools uharfbuzz
FONT_FOLDER holds Geist.ttf and JBM.ttf (OFL, github.com/google/fonts, ofl/geist and ofl/jetbrainsmono).
social-preview.svg is written there too. Its PNG goes into the GitHub settings of the repository.

The mark: three agents at the ends of a V, connected. Blue is Codex, green Claude, white ChatGPT.
The diagrams use the same colors, and a line has the color of its sender.
workflows and the logo have no background, so there is one file for dark and one for light pages.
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
COLORS = dict(card='#0b1629', node='#122139', inset='#0d1a2f', edge='#243753', ink='#f2f6fc', soft='#9fb1cb',
              chatgpt='#dfe8f5', claude='#34d399', codex='#5aa0ff')
DARK = dict(COLORS, node='#151b23', inset='#1b232e', edge='#3d444d', ink='#f0f6fc', soft='#a8b3c1', chatgpt='#c9d5e3', claude='#3ddc97', codex='#6aaaff',
            tclaude='#10261f', tcodex='#111f36', tchatgpt='#232c38', eye='#0f1722')
LIGHT = dict(COLORS, node='#f6f8fa', inset='#ffffff', edge='#c9d1da', ink='#10233f', soft='#55606e', chatgpt='#4a5768', claude='#0b8f5f', codex='#1f63e0',
             tclaude='#ebf9f3', tcodex='#edf4ff', tchatgpt='#e6ebf1', eye='#ffffff')
TILE = dict(chatgpt='#26364f', claude='#12403c', codex='#17386b')
ICONS = dict(  # 24 x 24, drawn as lines
    chatgpt='M6.5 4.5h11a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H11l-4.5 3.5V16.5a3 3 0 0 1-3-3v-6a3 3 0 0 1 3-3zM8 9h8M8 12.2h5',
    claude='M7 3.5h7l4.5 4.5v10a2.5 2.5 0 0 1-2.5 2.5H7A2.5 2.5 0 0 1 4.5 18V6A2.5 2.5 0 0 1 7 3.5zM13.5 3.8V8.5H18.2M8 12.5h7M8 16h4.5',
    codex='M8 7l-5 5 5 5M16 7l5 5-5 5M13.7 5l-3.4 14',
    remote='M5 4h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM12 16v4M8 20h8',
    window='M5 4.5h14a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2zM3 9.5h18',
    back='M5 4.5h14a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2zM7 9.5l3 2.5-3 2.5M12.5 15H17',
    send='M4 8.5h15M15 4.5l4 4-4 4M20 15.5H5M9 11.5l-4 4 4 4',
    keep='M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5V12l3 2',
    queue='M4 6h16M4 12h16M4 18h10')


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
        hb.shape(self.hb, buf, {'kern': True, 'liga': False, 'calt': False})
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


class Svg:
    def __init__(self, w, h, title, desc='', colors=COLORS):
        self.w, self.h, self.title, self.desc, self.c = w, h, title, desc, colors
        self.defs, self.extra, self.body = {}, {}, []

    def add(self, s):
        self.body.append(s)

    def box(self, x, y, w, h, fill='node', edge='edge', r=12, dash=''):
        self.add(f'<rect x="{x + .5}" y="{y + .5}" width="{w - 1}" height="{h - 1}" rx="{r}" fill="{self.c.get(fill, fill)}" stroke="{self.c.get(edge, edge)}"'
                 + (f' stroke-dasharray="{dash}"' if dash else '') + '/>')

    def text(self, x, y, s, size=14.5, face='text', fill='ink', anchor='start', fit=None, track=0):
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
        def hue(name, top, low, x):
            return (f'<linearGradient id="{name}" gradientUnits="userSpaceOnUse" x1="{x}" y1="8" x2="{x + 38}" y2="44">'
                    f'<stop stop-color="{top}"/><stop offset="1" stop-color="{low}"/></linearGradient>')

        def agent(x, y, fill, eye):
            return (f'<rect x="{x - 19}" y="{y - 16.5}" width="38" height="33" rx="11.5" fill="{fill}"/>'
                    f'<path d="M{x - 7.2} {y - 2.6}v5.2M{x + 7.2} {y - 2.6}v5.2" stroke="{eye}" stroke-width="5.2" stroke-linecap="round"/>')

        self.extra['mark'] = (hue('blue', '#5aa6ff', '#1f63f2', 4) + hue('green', '#4be3a0', '#0fa66a', 58)
                              + '<g id="mark"><path d="M25 26 50 74" stroke="#2487e6" stroke-width="10"/><path d="M75 26 50 74" stroke="#17b594" stroke-width="10"/>'
                              + agent(22, 23, 'url(#blue)', '#fff') + agent(78, 23, 'url(#green)', '#fff')
                              + agent(50, 77, self.c['ink'], self.c.get('eye', '#0f1a2c')) + '</g>')
        self.add(f'<use href="#mark" transform="translate({x:.1f} {y:.1f}) scale({size / 100:.4f})"/>')

    def icon(self, x, y, size, name, color, width=1.7):
        self.add(f'<path transform="translate({x:g} {y:g}) scale({size / 24:.4f})" d="{ICONS[name]}" stroke="{self.c.get(color, color)}" '
                 f'stroke-width="{width * 24 / size:.2f}" stroke-linecap="round" stroke-linejoin="round"/>')

    def tile(self, x, y, who, icon=None, size=38):
        self.add(f'<rect x="{x}" y="{y}" width="{size}" height="{size}" rx="10" fill="{TILE[who]}"/>')
        self.icon(x + size * .22, y + size * .22, size * .56, icon or who, who)

    def node(self, x, y, w, who, name, does, icon=None, h=66):
        """One step: who, and what they do."""
        self.box(x, y, w, h)
        self.tile(x + 12, y + h / 2 - 19, who, icon)
        self.text(x + 60, y + h / 2 - 4, name, 16, 'bold', fit=w - 72)
        self.text(x + 60, y + h / 2 + 16, does, 14, fill='soft', fit=w - 72)

    def way(self, points, who, dash=False, both=False, r=12):
        """A message through these points, with an open arrow at its end."""
        d = 'M{:g} {:g}'.format(*points[0])
        for (ax, ay), (bx, by), (cx, cy) in zip(points, points[1:], points[2:]):
            u, v = hypot(bx - ax, by - ay), hypot(cx - bx, cy - by)
            d += f'L{bx - (bx - ax) / u * r:g} {by - (by - ay) / u * r:g}Q{bx:g} {by:g} {bx + (cx - bx) / v * r:g} {by + (cy - by) / v * r:g}'
        d += 'L{:g} {:g}'.format(*points[-1])

        def head(a, b):
            n = hypot(b[0] - a[0], b[1] - a[1])
            ux, uy = (b[0] - a[0]) / n * 5.5, (b[1] - a[1]) / n * 5.5
            return f'M{b[0] - ux - uy:.1f} {b[1] - uy + ux:.1f}L{b[0]:g} {b[1]:g}L{b[0] - ux + uy:.1f} {b[1] - uy - ux:.1f}'

        heads = head(points[-2], points[-1]) + (head(points[1], points[0]) if both else '')
        self.add(f'<g stroke="{self.c[who]}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="{d}"'
                 + (' stroke-dasharray="1 5.5" stroke-width="2.2"' if dash else '') + f'/><path d="{heads}"/></g>')

    def save(self, name, folder=OUT):
        glyphs = ''.join(f'<path id="{k}" d="{p}"/>' for k, p in self.defs.values())
        svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {self.w} {self.h}" width="{self.w}" height="{self.h}" fill="none" role="img" aria-label="{escape(self.title)}">'
               f'<title>{escape(self.title)}</title>' + (f'<desc>{escape(self.desc)}</desc>' if self.desc else '')
               + f'<defs>{"".join(self.extra.values())}{glyphs}</defs>\n' + '\n'.join(self.body) + '\n</svg>\n')
        (folder / name).write_text(svg, encoding='utf8', newline='\n')
        print(f'{name:20} {len(svg) / 1024:5.1f} KB')


def lockup(svg, x, y, size, draw=True):
    """Mark and name, y is the middle. Returns the width."""
    d, gap, space = size * 1.28, size * .34, size * .24
    a, b = FACES['heavy'].width('Vmax', size, -.03), FACES['light'].width('Nexus', size, -.025)
    if draw:
        svg.mark(x, y - d / 2, d)
        svg.text(x + d + gap, y + size * .355, 'Vmax', size, 'heavy', track=-.03)
        svg.text(x + d + gap + a + space, y + size * .355, 'Nexus', size, 'light', track=-.025)
    return d + gap + a + space + b


def logo(name, colors):
    svg = Svg(0, 96, 'Vmax Nexus', colors=colors)
    svg.w = round(lockup(svg, 0, 48, 72)) + 2
    svg.save(name)


def workflows(name, colors):
    W, SIDE, X = 880, 124, 190  # X: left edge of the computer, the same distance on the right
    svg = Svg(W, 566, 'Ba quy trình làm việc của Vmax Nexus',
              'ChatGPT giao yêu cầu, Vmax Nexus trên máy tính của bạn chuyển đến agent, rồi ChatGPT đánh giá kết quả. '
              'Quy trình 1: Codex thực hiện toàn bộ. Quy trình 2: Claude thực hiện toàn bộ. Quy trình 3: Claude lập kế hoạch, Codex thực hiện. '
              'Khi Claude cần xem xét, kết quả của Codex quay lại Claude, rồi Claude giao vòng tiếp theo hoặc gửi kết luận cho ChatGPT.', colors)
    L, R, B = X + 22, W - X - 22, 508

    def side(x, title, lines):
        svg.box(x, 0, SIDE, B, 'node', 'edge', 12)
        svg.add(f'<rect x="{x + SIDE / 2 - 22}" y="176" width="44" height="44" rx="11" fill="{colors["tchatgpt"]}"/>')
        svg.icon(x + SIDE / 2 - 12.5, 185.5, 25, 'chatgpt', 'chatgpt')
        svg.text(x + SIDE / 2, 246, 'ChatGPT', 17, 'bold', anchor='middle')
        svg.text(x + SIDE / 2, 269, title, 14.5, anchor='middle', fit=SIDE - 12)
        for i, s in enumerate(lines):
            svg.text(x + SIDE / 2, 296 + i * 20, s, 13.5, fill='soft', anchor='middle', fit=SIDE - 12)

    def head(y, n, title, option):
        svg.add(f'<circle cx="{L + 12}" cy="{y - 5.5}" r="12" stroke="{colors["soft"]}" stroke-width="1.4"/>')
        svg.text(L + 12, y - .7, n, 13.5, 'bold', anchor='middle')
        svg.text(L + 34, y, title, 16.5, 'bold', track=-.008)
        svg.text(R, y - .5, option, 12, 'mono', 'soft', 'end')

    def agent(x, x2, y, who, name, steps):
        svg.add(f'<rect x="{x + .75}" y="{y + .75}" width="{x2 - x - 1.5}" height="60.5" rx="11" fill="{colors["t" + who]}" stroke="{colors[who]}" stroke-width="1.5"/>')
        svg.icon(x + 16, y + 19.5, 23, who, who, 1.8)
        svg.text(x + 52, y + 27, name, 16, 'bold')
        svg.text(x + 52, y + 47, steps, 13.5, fill='soft', fit=x2 - x - 58)

    def note(x, y, s, anchor='middle'):
        svg.text(x, y, s, 13.5, fill='soft', anchor=anchor)

    side(0, 'Giao yêu cầu', ('mô tả công việc,', 'chọn quy trình'))
    side(W - SIDE, 'Đánh giá', ('đối chiếu với', 'yêu cầu ban đầu'))
    svg.add(f'<rect x="{X + .75}" y=".75" width="{W - 2 * X - 1.5}" height="{B - 1.5}" rx="14" stroke="{colors["edge"]}" stroke-width="1.5" stroke-dasharray="6 5"/>')
    svg.mark(L, 15, 25)
    w = svg.text(L + 34, 33, 'Vmax Nexus', 15, 'bold')
    svg.text(L + 34 + w + 9, 33, 'trên máy tính của bạn', 14, fill='soft')
    line = lambda y: svg.add(f'<path d="M{X + 1} {y + .5}H{W - X - 1}" stroke="{colors["edge"]}" stroke-opacity=".65"/>')

    for y, n, title, who, who_name, steps in ((54, '1', 'Codex thực hiện toàn bộ', 'codex', 'Codex', 'Phân tích, lập trình, kiểm thử'),
                                              (184, '2', 'Claude thực hiện toàn bộ', 'claude', 'Claude', 'Nghiên cứu, soạn thảo, thiết kế hoặc lập trình')):
        line(y)
        head(y + 32, n, title, '--to ' + who)
        t = y + 50
        agent(L, R, t, who, who_name, steps)
        svg.way([(SIDE + 6, t + 31), (L - 6, t + 31)], 'chatgpt')
        svg.way([(R + 6, t + 31), (W - SIDE - 6, t + 31)], who)
        note((SIDE + X) / 2, t + 21, 'yêu cầu')
        note((W - SIDE + W - X) / 2, t + 21, 'kết quả')

    line(314)
    head(346, '3', 'Claude lập kế hoạch, Codex thực hiện', '--to claude+codex')
    t, mid = 392, (L + R) / 2
    a, b = mid - 37, mid + 37
    agent(L, a, t, 'claude', 'Claude', 'Lập kế hoạch')
    agent(b, R, t, 'codex', 'Codex', 'Lập trình, kiểm thử')
    svg.way([(SIDE + 6, t + 31), (L - 6, t + 31)], 'chatgpt')
    note((SIDE + X) / 2, t + 21, 'yêu cầu')
    svg.way([(a + 6, t + 31), (b - 6, t + 31)], 'claude')
    note(mid, t + 21, 'kế hoạch')
    svg.way([(R + 6, t + 31), (W - SIDE - 6, t + 31)], 'codex')
    note((W - SIDE + W - X) / 2, t + 21, 'kết quả')
    ca, cb = (L + a) / 2, (b + R) / 2
    svg.way([(ca, t - 5), (ca, t - 23), (W - SIDE - 6, t - 23)], 'claude', dash=True)
    note((W - SIDE + W - X) / 2, t - 33, 'kết luận')
    svg.way([(cb, t + 67), (cb, t + 91), (ca, t + 91), (ca, t + 67)], 'codex', dash=True)
    note(mid, t + 84, 'trả kết quả để Claude xem xét')

    y, x = 545, 0
    for who, dash, s in (('chatgpt', False, 'Luồng chính'), ('chatgpt', True, 'Khi Claude cần xem xét kết quả')):
        svg.way([(x + 1, y), (x + 32, y)], who, dash=dash)
        x += 42 + svg.text(x + 42, y + 5, s, 13.5, fill='soft') + 26
    x = W
    for who, s in (('codex', 'Codex'), ('claude', 'Claude'), ('chatgpt', 'ChatGPT')):
        x -= svg.text(x, y + 5, s, 13.5, fill='soft', anchor='end') + 12
        svg.add(f'<circle cx="{x + 1}" cy="{y}" r="4.5" fill="{colors[who]}"/>')
        x -= 20
    svg.text(x, y + 5, 'Màu đường nối theo bên gửi:', 13.5, fill='soft', anchor='end')
    svg.save(name)


def architecture():
    W, H = 880, 448
    svg = Svg(W, H, 'Kiến trúc Vmax Nexus',
              'ChatGPT kết nối đến máy tính của bạn qua Remote Desktop Commander. Trên máy, Vmax Nexus chuyển tin nguyên văn, duy trì phiên, hàng đợi và lịch sử. '
              'Claude Code nhận tin trong cửa sổ VS Code qua vmax-bridge, hoặc chạy nền bằng claude -p. Codex nhận tin trong cửa sổ VS Code qua hàng đợi gốc, hoặc chạy nền bằng app-server. '
              'Nexus không gọi model và không thay đổi quyền.')
    svg.box(0, 0, W, H, 'card', r=16)
    svg.box(262, 24, 594, 400, 'none', '#35507a', 14, '4 5')
    svg.text(284, 52, 'Máy tính của bạn', 14.5, 'bold', 'soft')

    svg.node(24, 124, 186, 'chatgpt', 'ChatGPT', 'Giao và đánh giá')
    svg.node(24, 270, 186, 'chatgpt', 'Desktop', 'Commander', 'remote')
    svg.way([(117, 197), (117, 263)], 'chatgpt', both=True)
    svg.way([(217, 303), (277, 303)], 'chatgpt', both=True)

    top, x, w = 72, 284, 216
    svg.box(x, top, w, 330, 'node', '#2f6fb0', 14)
    svg.mark(x + 20, top + 20, 46)
    svg.text(x + 78, top + 40, 'Vmax Nexus', 17, 'bold', track=-.01)
    svg.text(x + 78, top + 60, 'Lớp giao tiếp', 14, fill='soft')
    line = lambda y, a, b: svg.add(f'<path d="M{a} {y + .5}H{b}" stroke="{COLORS["edge"]}"/>')
    line(top + 88, x + 20, x + w - 20)
    for i, (icon, s) in enumerate((('send', 'Chuyển tin nguyên văn'), ('keep', 'Duy trì phiên làm việc'), ('queue', 'Hàng đợi và lịch sử'))):
        y = top + 122 + i * 36
        svg.icon(x + 20, y - 13, 17, icon, '#4fc3d9', 1.5)
        svg.text(x + 46, y, s, 14.5, fit=w - 56)
    line(top + 222, x + 20, x + w - 20)
    svg.text(x + 20, top + 254, 'Không gọi model', 14, fill='soft')
    svg.text(x + 20, top + 278, 'Không thay đổi quyền', 14, fill='soft')
    svg.text(x + 20, top + 302, 'Dữ liệu lưu tại máy', 14, fill='soft')

    x, w = 566, 268
    for y, who, name, rows in ((top, 'claude', 'Claude Code', (('window', 'Cửa sổ VS Code', 'vmax-bridge'), ('back', 'Chạy nền', 'claude -p'))),
                               (top + 172, 'codex', 'Codex', (('window', 'Cửa sổ VS Code', 'native queue'), ('back', 'Chạy nền', 'app-server')))):
        svg.box(x, y, w, 158, 'node', 'edge', 14)
        svg.tile(x + 14, y + 13, who, size=34)
        svg.text(x + 59, y + 36, name, 17, 'bold', track=-.01)
        for i, (icon, s, via) in enumerate(rows):
            t = y + 60 + i * 43
            svg.box(x + 12, t, w - 24, 36, 'inset', 'edge', 8)
            svg.icon(x + 22, t + 10, 16, icon, who, 1.4)
            svg.text(x + 46, t + 23, s, 14)
            svg.text(x + w - 22, t + 22.5, via, 12, 'mono', 'soft', 'end')
        svg.way([(507, y + 79), (559, y + 79)], who, both=True)
    svg.save('architecture.svg')


if __name__ == '__main__':
    fonts = Path(sys.argv[1])
    FACES = {k: Face(fonts / f, w) for k, f, w in (('text', 'Geist.ttf', 420), ('bold', 'Geist.ttf', 600), ('heavy', 'Geist.ttf', 690),
                                                    ('light', 'Geist.ttf', 360), ('mono', 'JBM.ttf', 450))}
    logo('logo-dark.svg', DARK)
    logo('logo-light.svg', LIGHT)
    workflows('workflows-dark.svg', DARK)
    workflows('workflows-light.svg', LIGHT)
    architecture()
    svg = Svg(1280, 640, 'Vmax Nexus')
    svg.add('<path d="M0 0H1280V640H0z" fill="#0b1629"/>')
    lockup(svg, (1280 - lockup(svg, 0, 0, 124, False)) / 2, 272, 124)
    svg.text(640, 432, 'Automate communication, not agent intelligence.', 34, fill='soft', anchor='middle')
    svg.save('social-preview.svg', fonts)
