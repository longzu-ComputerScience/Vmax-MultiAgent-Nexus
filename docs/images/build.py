"""Draws the images in this folder. Text becomes outlines, so it looks the same on every computer.

Usage: python docs/images/build.py FONT_FOLDER
Needs: pip install fonttools uharfbuzz
FONT_FOLDER holds FamiljenGrotesk[wght].ttf (OFL, github.com/google/fonts) as Familjen.ttf.
social-preview.svg is written there too. Its PNG goes into the GitHub settings of the repository.

The idea: one disc, cut by a V into three parts: Claude, ChatGPT, Codex. Nexus is the gap between
them. In the diagrams everything is neutral, only the way of a message has a color.
"""
import sys
from io import BytesIO
from math import hypot, sqrt
from pathlib import Path
from xml.sax.saxutils import escape

import uharfbuzz as hb
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

OUT = Path(__file__).parent
BG, CARD, INSET, EDGE = '#08090a', '#16181b', '#212429', '#33373d'
INK, SOFT, DIM, WAY = '#f4f3ef', '#a9adb4', '#4a4e55', '#ffb53d'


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

    def outline(self, name):
        pen = SVGPathPen(self.glyphs, ntos=lambda v: str(round(v)))
        self.glyphs[name].draw(pen)
        return pen.getCommands()


def disc(gap, a=20):
    """The three parts of the mark in a 100 box: the V runs from (a, 0) to (50, 100)."""
    r, dx, dy = 50, 50 - a, 100
    n = hypot(dx, dy)
    ux, uy = dx / n, dy / n

    def edge(shift):  # the left arm moved sideways by shift: where it enters and leaves the circle
        px, py = a - 50 + shift * uy, -50 - shift * ux
        b, c = px * ux + py * uy, px * px + py * py - r * r
        q = sqrt(b * b - c)
        return [(50 + px + t * ux, 50 + py + t * uy) for t in (-b - q, -b + q)]

    p = lambda v: f'{v[0]:.2f} {v[1]:.2f}'
    flip = lambda v: (100 - v[0], v[1])
    top, low = edge(-gap / 2)
    left = f'M{p(top)}L{p(low)}A50 50 0 0 1 {p(top)}z'
    right = f'M{p(flip(top))}L{p(flip(low))}A50 50 0 0 0 {p(flip(top))}z'
    head = edge(gap / 2)[0]
    tip = (50, head[1] + (50 - head[0]) * uy / ux)
    return {'claude': left, 'chatgpt': f'M{p(head)}A50 50 0 0 1 {p(flip(head))}L{p(tip)}z', 'codex': right}


class Svg:
    def __init__(self, w, h, title, desc='', plate=14):
        self.w, self.h, self.title, self.desc = w, h, title, desc
        self.defs, self.body = {}, []
        if plate:
            self.box(.5, .5, w - 1, h - 1, BG, EDGE, plate)
        else:
            self.add(f'<path d="M0 0H{w}V{h}H0z" fill="{BG}"/>')

    def add(self, s):
        self.body.append(s)

    def box(self, x, y, w, h, fill=CARD, edge=EDGE, r=10, width=1):
        self.add(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}" fill="{fill}" stroke="{edge}" stroke-width="{width}"/>')

    def text(self, x, y, s, size=18, face='text', fill=INK, anchor='start', fit=None, track=0):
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
        self.add(f'<g transform="translate({x:.1f} {y:.1f}) scale({k:.5f} {-k:.5f})" fill="{fill}">{"".join(uses)}</g>')
        return width

    def mark(self, x, y, size, lit=None, gap=8):
        """lit: the one agent that is meant. Without it the whole mark."""
        parts = ''.join(f'<path d="{d}" fill="{INK if lit in (None, k) else DIM}"/>' for k, d in disc(gap).items())
        self.add(f'<g transform="translate({x:.1f} {y:.1f}) scale({size / 100:.4f})">{parts}</g>')

    def name(self, x, y, s, lit=None, size=24):
        """Mark and name, centered on x."""
        f = FACES['bold']
        w = f.shape(s, -.01)[1] * size / f.units
        d = size * .84
        left = x - (w + d + 9) / 2
        self.mark(left, y - size * .335 - d / 2, d, lit, 11)
        self.text(left + d + 9, y, s, size, 'bold', track=-.01)

    def way(self, points, dash=False, both=False, r=12):
        """The way of a message through these points, with round corners."""
        d = 'M{:g} {:g}'.format(*points[0])
        for (ax, ay), (bx, by), (cx, cy) in zip(points, points[1:], points[2:]):
            u, v = hypot(bx - ax, by - ay), hypot(cx - bx, cy - by)
            d += f'L{bx - (bx - ax) / u * r:g} {by - (by - ay) / u * r:g}Q{bx:g} {by:g} {bx + (cx - bx) / v * r:g} {by + (cy - by) / v * r:g}'
        d += 'L{:g} {:g}'.format(*points[-1])
        self.add(f'<path d="{d}" fill="none" stroke="{WAY}" stroke-width="2.5"' + (' stroke-dasharray="6 5"' if dash else '')
                 + (' marker-start="url(#h)"' if both else '') + ' marker-end="url(#h)"/>')

    def save(self, name, folder=OUT):
        marker = ('<marker id="h" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="13" markerHeight="13" markerUnits="userSpaceOnUse" orient="auto-start-reverse">'
                  f'<path d="M0 .8 11.5 6 0 11.2z" fill="{WAY}"/></marker>') if any('#h)' in b for b in self.body) else ''
        glyphs = ''.join(f'<path id="{k}" d="{p}"/>' for k, p in self.defs.values())
        svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {self.w} {self.h}" width="{self.w}" height="{self.h}" role="img" aria-label="{escape(self.title)}">'
               f'<title>{escape(self.title)}</title>' + (f'<desc>{escape(self.desc)}</desc>' if self.desc else '')
               + f'<defs>{marker}{glyphs}</defs>\n' + '\n'.join(self.body) + '\n</svg>\n')
        (folder / name).write_text(svg, encoding='utf8', newline='\n')
        print(f'{name:20} {len(svg) / 1024:5.1f} KB')


def lockup(svg, y, size):
    f = FACES['logo']
    word = f.shape('Vmax Nexus', -.025)[1] * size / f.units
    d = size * .92
    gap = size * .3
    x = (svg.w - d - gap - word) / 2
    svg.mark(x, y - d / 2, d)
    svg.text(x + d + gap, y + size * .335, 'Vmax Nexus', size, 'logo', track=-.025)


def workflows():
    svg = Svg(760, 776, 'Ba cách làm việc của Vmax Nexus',
              'Một: ChatGPT giao Codex làm trọn. Hai: ChatGPT giao Claude làm trọn. Ba: Claude nghiên cứu và lập kế hoạch, Codex thực thi. '
              'Claude chọn trong từng vòng: kết quả của Codex về thẳng ChatGPT, hoặc quay lại Claude để làm vòng tiếp theo. Cuối cùng ChatGPT xem lại kết quả.')

    def head(x, y, n, title, note):
        w = svg.text(x, y, n, 25, 'bold', WAY)
        svg.text(x + w + 11, y, title, 25, 'bold', track=-.01)
        svg.text(x, y + 28, note, 20, fill=SOFT)

    def chatgpt(x, y, w):
        svg.box(x, y, w, 76)
        svg.name(x + w / 2, y + 33, 'ChatGPT', 'chatgpt')
        svg.text(x + w / 2, y + 59, 'giao việc và xem lại kết quả', 20, fill=SOFT, anchor='middle', fit=w - 24)

    def agent(x, y, w, s, lit, does):
        svg.box(x, y, w, 84)
        svg.name(x + w / 2, y + 37, s, lit)
        svg.text(x + w / 2, y + 63, does, 20, fill=SOFT, anchor='middle', fit=w - 12)

    svg.add(f'<path d="M380 40V336M36 372H724" stroke="{EDGE}"/>')
    for x, n, title, note, s, does in ((36, '1', 'Codex làm trọn', 'Chủ yếu là mã, sửa lỗi, kiểm thử', 'Codex', 'tự làm từ đầu đến cuối'),
                                       (408, '2', 'Claude làm trọn', 'Nghiên cứu, viết, giao diện, hoặc mã', 'Claude', 'tự làm từ đầu đến cuối')):
        head(x, 60, n, title, note)
        chatgpt(x, 114, 316)
        agent(x + 52, 252, 212, s, s.lower(), does)
        svg.way([(x + 28, 191), (x + 28, 294), (x + 50, 294)])
        svg.way([(x + 264, 294), (x + 288, 294), (x + 288, 193)])
        svg.text(x + 40, 226, 'yêu cầu', 20)
        svg.text(x + 276, 226, 'kết quả', 20, anchor='end')

    head(36, 418, '3', 'Claude lập kế hoạch, Codex thực thi', 'Trong mỗi vòng, Claude chọn kết quả của Codex đi về đâu')
    chatgpt(36, 472, 688)
    y = 614
    agent(116, y, 220, 'Claude', 'claude', 'nghiên cứu, kế hoạch')
    agent(438, y, 206, 'Codex', 'codex', 'thực thi, kiểm thử')
    m = y + 42
    svg.way([(64, 549), (64, m), (114, m)])
    svg.text(76, 586, 'yêu cầu', 20)
    svg.way([(336, m), (436, m)])
    svg.text(386, m - 12, 'kế hoạch', 20, anchor='middle')
    svg.way([(644, m), (696, m), (696, 551)])
    svg.text(684, 586, 'đã đủ: về thẳng ChatGPT', 20, anchor='end')
    svg.way([(226, y), (226, 551)], dash=True)
    svg.text(238, 586, 'Claude đã xong', 20)
    svg.way([(541, y + 84), (541, y + 124), (226, y + 124), (226, y + 87)], dash=True)
    svg.text(384, y + 114, 'cần thêm vòng: về lại Claude', 20, anchor='middle')
    svg.save('workflows.svg')


def architecture():
    svg = Svg(760, 800, 'Vmax Nexus nằm ở đâu',
              'ChatGPT kết nối đến máy của bạn qua Desktop Commander. Trên máy, Nexus chuyển tin đến phiên Claude Code hoặc Codex. '
              'Phiên đang mở trong VS Code nhận tin ngay tại cửa sổ, qua vmax-bridge với Claude và hàng đợi gốc với Codex. Phiên không mở thì chạy ở nền. '
              'Model, công cụ, skill và quyền là của bạn.')
    svg.box(210, 36, 340, 76)
    svg.name(380, 69, 'ChatGPT', 'chatgpt')
    svg.text(380, 95, 'nơi bạn trò chuyện và giao việc', 20, fill=SOFT, anchor='middle')
    svg.way([(380, 114), (380, 262)], both=True)
    svg.box(270, 146, 220, 42, BG, DIM, 21)
    svg.text(380, 173, 'Desktop Commander', 20, anchor='middle')
    svg.add(f'<rect x="36.5" y="222.5" width="687" height="541" rx="12" fill="none" stroke="{EDGE}"/>')
    svg.text(60, 252, 'Máy của bạn', 20, fill=SOFT)

    svg.box(60, 266, 640, 84, BG, WAY, 10, 1.5)
    svg.name(380, 301, 'Vmax Nexus')
    svg.text(380, 329, 'chuyển nguyên văn tin nhắn, giữ phiên, hàng đợi và lịch sử', 20, fill=SOFT, anchor='middle', fit=610)

    for x, s, lit, via in ((60, 'Claude Code', 'claude', 'vmax-bridge'), (392, 'Codex', 'codex', 'hàng đợi gốc')):
        svg.box(x, 440, 308, 226)
        for i, (a, b) in enumerate((('Cửa sổ', 'VS Code đang mở'), ('Không mở:', 'chạy ở nền'))):
            left, w = (x + 12, 168) if i == 0 else (x + 188, 108)
            svg.box(left, 454, w, 76, INSET, EDGE, 7)
            svg.text(left + w / 2, 485, a, 20, anchor='middle')
            svg.text(left + w / 2, 510, b, 20, anchor='middle', fit=w - 8)
        svg.way([(x + 40, 352), (x + 40, 452)], both=True)
        svg.text(x + 54, 408, via, 20, fill=SOFT)
        svg.way([(x + 242, 352), (x + 242, 452)], dash=True, both=True)
        svg.name(x + 154, 576, s, lit)
        svg.text(x + 154, 609, 'phiên, model, công cụ,', 20, fill=SOFT, anchor='middle')
        svg.text(x + 154, 636, 'skill và quyền của chính bạn', 20, fill=SOFT, anchor='middle')
    svg.text(380, 706, 'Nexus không gọi model, không thêm luật, không đổi quyền.', 20, anchor='middle')
    svg.text(380, 736, 'Chỉ gửi khi lượt chạy nằm trong gói subscription.', 20, anchor='middle')
    svg.save('architecture.svg')


if __name__ == '__main__':
    fonts = Path(sys.argv[1])
    FACES = {k: Face(fonts / 'Familjen.ttf', w) for k, w in (('text', 440), ('bold', 620), ('logo', 560))}
    svg = Svg(1200, 260, 'Vmax Nexus', plate=18)
    lockup(svg, 130, 112)
    svg.save('logo.svg')
    svg = Svg(1280, 640, 'Vmax Nexus', plate=0)
    lockup(svg, 280, 138)
    svg.text(640, 436, 'Automate communication, not agent intelligence.', 36, fill=SOFT, anchor='middle')
    svg.save('social-preview.svg', fonts)
    workflows()
    architecture()
