"""Draws the images in this folder. Text becomes outlines, so it looks the same on every computer.

Usage: python docs/images/build.py FONT_FOLDER
Needs: pip install fonttools uharfbuzz
FONT_FOLDER holds Geist.ttf and JBM.ttf (OFL, github.com/google/fonts, ofl/geist and ofl/jetbrainsmono).
social-preview.svg is written there too. Its PNG goes into the GitHub settings of the repository.

The mark: a V that connects three points, ChatGPT, Claude and Codex, inside a hexagon.
In the diagrams white is ChatGPT, green Claude, blue Codex. A line has the color of its sender.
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
    def __init__(self, w, h, title, desc='', ink=COLORS['ink']):
        self.w, self.h, self.title, self.desc = w, h, title, desc
        self.c = dict(COLORS, ink=ink)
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
        self.extra['mark'] = ('<linearGradient id="hue" gradientUnits="userSpaceOnUse" x1="14" y1="14" x2="86" y2="86"><stop stop-color="#3b86ff"/>'
                              '<stop offset=".5" stop-color="#12a5cf"/><stop offset="1" stop-color="#25cf86"/></linearGradient>'
                              '<g id="mark"><path d="M50 7 87 28.5V71.5L50 93 13 71.5V28.5z" fill="url(#hue)" stroke="url(#hue)" stroke-width="10" stroke-linejoin="round"/>'
                              '<path d="M31 36 50 70 69 36" stroke="#fff" stroke-width="8.5" stroke-linejoin="round"/>'
                              '<g fill="#fff"><circle cx="31" cy="36" r="8.5"/><circle cx="69" cy="36" r="8.5"/><circle cx="50" cy="70" r="8.5"/></g></g>')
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

    def label(self, x, y, s, back='card'):
        """Words on a line, the line makes room for them."""
        w = FACES['text'].width(s, 14)
        self.add(f'<path d="M{x - w / 2 - 9:.1f} {y - 6}h{w + 18:.1f}v12h-{w + 18:.1f}z" fill="{self.c[back]}"/>')
        self.text(x, y + 5, s, 14, fill='soft', anchor='middle')

    def save(self, name, folder=OUT):
        glyphs = ''.join(f'<path id="{k}" d="{p}"/>' for k, p in self.defs.values())
        svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {self.w} {self.h}" width="{self.w}" height="{self.h}" fill="none" role="img" aria-label="{escape(self.title)}">'
               f'<title>{escape(self.title)}</title>' + (f'<desc>{escape(self.desc)}</desc>' if self.desc else '')
               + f'<defs>{"".join(self.extra.values())}{glyphs}</defs>\n' + '\n'.join(self.body) + '\n</svg>\n')
        (folder / name).write_text(svg, encoding='utf8', newline='\n')
        print(f'{name:20} {len(svg) / 1024:5.1f} KB')


def lockup(svg, x, y, size, draw=True):
    """Mark and name, y is the middle. Returns the width."""
    d, gap, space = size * 1.36, size * .3, size * .24
    a, b = FACES['heavy'].width('Vmax', size, -.03), FACES['light'].width('Nexus', size, -.025)
    if draw:
        svg.mark(x, y - d / 2, d)
        svg.text(x + d + gap, y + size * .355, 'Vmax', size, 'heavy', track=-.03)
        svg.text(x + d + gap + a + space, y + size * .355, 'Nexus', size, 'light', track=-.025)
    return d + gap + a + space + b


def logo(name, ink):
    svg = Svg(0, 100, 'Vmax Nexus', ink=ink)
    svg.w = round(lockup(svg, 0, 50, 72)) + 2
    svg.save(name)


def workflows():
    W, N, H = 880, 160, 66
    svg = Svg(W, 640, 'Ba quy trình làm việc của Vmax Nexus',
              'Quy trình 1: ChatGPT giao yêu cầu, Codex thực hiện toàn bộ, ChatGPT đánh giá. Quy trình 2: ChatGPT giao yêu cầu, Claude thực hiện toàn bộ, ChatGPT đánh giá. '
              'Quy trình 3: ChatGPT giao yêu cầu, Claude lập kế hoạch, Codex thực hiện, ChatGPT đánh giá. Tùy quyết định của Claude, kết quả của Codex quay lại Claude để xem xét, '
              'rồi Claude giao vòng tiếp theo hoặc gửi kết luận cho ChatGPT.')
    gap = (W - 48 - 4 * N) / 3
    x1, x2, x3, x4 = (24 + i * (N + gap) for i in range(4))

    def card(y, h, n, title, note):
        svg.box(0, y, W, h, 'card', r=16)
        w = svg.text(24, y + 38, n, 15, 'mono', 'soft')
        svg.text(24 + w + 12, y + 38, title, 18.5, 'bold', track=-.012)
        svg.text(W - 24, y + 38, note, 14.5, fill='soft', anchor='end')

    def link(a, b, y, s, who):
        svg.way([(a + 7, y), (b - 7, y)], who)
        svg.text((a + b) / 2, y - 11, s, 13.5, fill='soft', anchor='middle', fit=b - a - 4)

    for y, n, title, note, who, name, does in (
            (0, '01', 'Codex thực hiện toàn bộ', 'Phát triển tính năng, sửa lỗi, kiểm thử', 'codex', 'Codex', 'Phân tích, lập trình và kiểm thử'),
            (172, '02', 'Claude thực hiện toàn bộ', 'Nghiên cứu, soạn thảo, thiết kế giao diện', 'claude', 'Claude', 'Nghiên cứu, thiết kế, soạn thảo hoặc lập trình')):
        card(y, 156, n, title, note)
        t = y + 64
        svg.node(x1, t, N, 'chatgpt', 'ChatGPT', 'Giao yêu cầu')
        svg.node(x2, t, x3 + N - x2, who, name, does)
        svg.node(x4, t, N, 'chatgpt', 'ChatGPT', 'Đánh giá')
        link(x1 + N, x2, t + H / 2, 'yêu cầu', 'chatgpt')
        link(x3 + N, x4, t + H / 2, 'kết quả', who)

    y = 344
    card(y, 296, '03', 'Claude lập kế hoạch, Codex thực hiện', 'Công việc cần nghiên cứu trước, một hoặc nhiều vòng')
    t = y + 118
    m, low, mid2, mid3, mid4 = t + H / 2, t + H, x2 + N / 2, x3 + N / 2, x4 + N / 2
    svg.way([(mid2, t - 7), (mid2, t - 36), (mid4, t - 36), (mid4, t - 7)], 'claude', dash=True)
    svg.label((mid2 + mid4) / 2, t - 36, 'Claude gửi kết luận')
    svg.way([(mid3 + 0, low + 7), (mid3, low + 36), (mid2, low + 36), (mid2, low + 7)], 'codex', dash=True)
    svg.label((mid2 + mid3) / 2, low + 36, 'trả kết quả cho Claude')
    svg.node(x1, t, N, 'chatgpt', 'ChatGPT', 'Giao yêu cầu')
    svg.node(x2, t, N, 'claude', 'Claude', 'Lập kế hoạch')
    svg.node(x3, t, N, 'codex', 'Codex', 'Thực hiện')
    svg.node(x4, t, N, 'chatgpt', 'ChatGPT', 'Đánh giá')
    link(x1 + N, x2, m, 'yêu cầu', 'chatgpt')
    link(x2 + N, x3, m, 'kế hoạch', 'claude')
    link(x3 + N, x4, m, 'kết quả', 'codex')
    b = y + 270
    svg.way([(24, b), (52, b)], 'chatgpt')
    svg.text(62, b + 5, 'Luồng chính', 13.5, fill='soft')
    svg.way([(160, b), (188, b)], 'chatgpt', dash=True)
    svg.text(198, b + 5, 'Khi Claude cần xem xét kết quả', 13.5, fill='soft')
    svg.mark(W - 24 - 18 - 8 - FACES['text'].width('Mọi tin nhắn đi qua Vmax Nexus', 13.5), b - 9, 18)
    svg.text(W - 24, b + 5, 'Mọi tin nhắn đi qua Vmax Nexus', 13.5, fill='soft', anchor='end')
    svg.save('workflows.svg')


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
    logo('logo-dark.svg', '#f5f8fd')
    logo('logo-light.svg', '#0b1a30')
    workflows()
    architecture()
    svg = Svg(1280, 640, 'Vmax Nexus')
    svg.add('<path d="M0 0H1280V640H0z" fill="#0b1629"/>')
    lockup(svg, (1280 - lockup(svg, 0, 0, 124, False)) / 2, 272, 124)
    svg.text(640, 432, 'Automate communication, not agent intelligence.', 34, fill='soft', anchor='middle')
    svg.save('social-preview.svg', fonts)
