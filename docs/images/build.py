"""Draws every image in this folder. Text becomes outlines, so it looks the same on every computer.

Usage: python docs/images/build.py FONT_FOLDER
Needs: pip install fonttools uharfbuzz
FONT_FOLDER holds two OFL fonts from github.com/google/fonts:
  Archivo.ttf  ofl/archivo/Archivo[wdth,wght].ttf
  JBM.ttf      ofl/jetbrainsmono/JetBrainsMono[wght].ttf

The idea: a V cut by one thin line into three pieces. The upper pieces are Claude and Codex, the
point is ChatGPT, the line is Nexus. In the diagrams each agent keeps its piece and color, and
everything Nexus does is a thin line.
"""
import sys
from io import BytesIO
from pathlib import Path
from xml.sax.saxutils import escape

import uharfbuzz as hb
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

OUT = Path(__file__).parent
BG, PANEL, EDGE = '#0b0c0e', '#121417', '#2b2f36'
INK, SOFT, DARK = '#f3f1ea', '#b3b7bf', '#0b0c0e'
LINE = '#c8f04a'
COLOR = {'claude': '#f2926a', 'codex': '#86b4ff', 'chatgpt': INK}
SLANT = 0.4


class Face:
    def __init__(self, file, **axes):
        font = instantiateVariableFont(TTFont(file), axes)
        data = BytesIO()
        font.save(data)
        self.glyphs, self.order, self.units = font.getGlyphSet(), font.getGlyphOrder(), font['head'].unitsPerEm
        self.hb = hb.Font(hb.Face(data.getvalue()))

    def shape(self, text):
        buf = hb.Buffer()
        buf.add_str(text)
        buf.guess_segment_properties()
        hb.shape(self.hb, buf, {'kern': True, 'liga': False, 'calt': False})
        x, out = 0, []
        for info, pos in zip(buf.glyph_infos, buf.glyph_positions):
            out.append((self.order[info.codepoint], x + pos.x_offset, pos.y_offset))
            x += pos.x_advance
        return out, x

    def outline(self, name):
        pen = SVGPathPen(self.glyphs, ntos=lambda v: str(round(v)))
        self.glyphs[name].draw(pen)
        return pen.getCommands()


class Svg:
    def __init__(self, w, h, title, desc='', plate=True, radius=16):
        self.w, self.h, self.title, self.desc = w, h, title, desc
        self.defs, self.body = {}, []
        if plate:
            self.add(f'<rect x=".5" y=".5" width="{w - 1}" height="{h - 1}" rx="{radius}" fill="{BG}" stroke="{EDGE}"/>')

    def add(self, s):
        self.body.append(s)

    def text(self, x, y, s, size=18, face='text', fill=INK, anchor='start', fit=None):
        f = FACES[face]
        glyphs, adv = f.shape(s)
        k = size / f.units
        width = adv * k
        if fit and width > fit:
            raise SystemExit(f'{self.title}: "{s}" is {width:.0f} wide, room for {fit:.0f}')
        x -= {'start': 0, 'middle': width / 2, 'end': width}[anchor]
        uses = []
        for name, gx, gy in glyphs:
            path = f.outline(name)
            if path:
                key = self.defs.setdefault((face, name), (f'g{len(self.defs)}', path))[0]
                uses.append(f'<use href="#{key}" x="{gx}"' + (f' y="{gy}"' if gy else '') + '/>')
        self.add(f'<g transform="translate({x:.1f} {y:.1f}) scale({k:.5f} {-k:.5f})" fill="{fill}">{"".join(uses)}</g>')
        return width

    def poly(self, points, fill, extra=''):
        self.add(f'<path d="M{" ".join(f"{round(x, 2):g} {round(y, 2):g}" for x, y in points)}z" fill="{fill}"{extra}/>')

    def wire(self, d, dash=False, both=False, head=True, width=3):
        self.add(f'<path d="{d}" fill="none" stroke="{LINE}" stroke-width="{width}" stroke-linejoin="round"'
                 + (' stroke-dasharray="7 6"' if dash else '') + (' marker-start="url(#h)"' if both else '')
                 + (' marker-end="url(#h)"' if head else '') + '/>')

    def piece(self, kind, x, y, w, h, *lines, size=21, small=16):
        """An agent as its part of the logo, x to x + w at the widest. Lines: name, then what it does."""
        s = SLANT * h
        self.poly({'claude': [(x, y), (x + w - s, y), (x + w, y + h), (x + s, y + h)],
                   'codex': [(x + s, y), (x + w, y), (x + w - s, y + h), (x, y + h)],
                   'chatgpt': [(x, y), (x + w, y), (x + w - s, y + h), (x + s, y + h)]}[kind], COLOR[kind])
        step = small * 1.4
        top = y + (h - size * .7 - step * (len(lines) - 1)) / 2 + size * .7
        for i, line in enumerate(lines):
            base = top + i * step + (2 if i else 0)
            low = (base - y) / h
            room = w - 2 * s * (low if kind == 'chatgpt' else max(low, 1 - low)) - 12
            self.text(x + w / 2, base, line, small if i else size, 'text' if i else 'bold', DARK, 'middle', room)

    def save(self, name):
        marker = (f'<marker id="h" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="13" markerHeight="13" markerUnits="userSpaceOnUse" '
                  f'orient="auto-start-reverse"><path d="M0 0 10 5 0 10z" fill="{LINE}"/></marker>') if any('#h)' in b for b in self.body) else ''
        glyphs = ''.join(f'<path id="{k}" d="{p}"/>' for k, p in self.defs.values())
        svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {self.w} {self.h}" width="{self.w}" height="{self.h}" role="img" aria-label="{escape(self.title)}">'
               f'<title>{escape(self.title)}</title>' + (f'<desc>{escape(self.desc)}</desc>' if self.desc else '')
               + f'<defs>{marker}{glyphs}</defs>\n' + '\n'.join(self.body) + '\n</svg>\n')
        (OUT / name).write_text(svg, encoding='utf8', newline='\n')
        print(f'{name:28} {len(svg) / 1024:6.1f} KB')


def mark(svg, x, y, h, colors=COLOR, line=LINE, tails=(16, 16), t=32, gap=15, w=5.5):
    """The V. h is its height, x its left edge. Returns its width and the height of the line."""
    k = h / 100
    mid = 55
    top, low = mid - gap / 2, mid + gap / 2
    W = 106
    p = lambda pts: [(x + a * k, y + b * k) for a, b in pts]
    s = SLANT
    svg.poly(p([(0, 0), (t, 0), (t + s * top, top), (s * top, top)]), colors['claude'])
    svg.poly(p([(W, 0), (W - t, 0), (W - t - s * top, top), (W - s * top, top)]), colors['codex'])
    svg.poly(p([(s * low, low), (W - s * low, low), (W - s * 100, 100), (s * 100, 100)]), colors['chatgpt'])
    a, b = s * mid - tails[0], W - s * mid + tails[1]
    svg.add(f'<path d="M{x + a * k:.2f} {y + mid * k:.2f}H{x + b * k:.2f}" stroke="{line}" stroke-width="{w * k:.2f}"/>')
    return W * k, y + mid * k


def logo():
    svg = Svg(1200, 260, 'Vmax Nexus')
    h, y = 88, 86
    size = h / .686
    word = FACES['name'].shape('max Nexus')[1] * size / FACES['name'].units
    x = (1200 - 106 * h / 100 - 6 - word) / 2
    w, line = mark(svg, x, y, h, tails=(0, 12))
    svg.text(x + w + 6, y + h, 'max Nexus', size, 'name')
    thick = 5.5 * h / 100
    svg.add(f'<path d="M1 {line:.2f}H{x + SLANT * 55 * h / 100 + 1:.2f}M{x + w + word + 34:.2f} {line:.2f}H1199" stroke="{LINE}" stroke-width="{thick:.2f}"/>')
    svg.save('logo.svg')

    svg = Svg(256, 256, 'Vmax Nexus', radius=52)
    mark(svg, 128 - 53 * 1.5, 53, 150, tails=(26, 26), w=6)
    svg.save('mark.svg')

    svg = Svg(1280, 640, 'Vmax Nexus', plate=False)
    svg.add(f'<rect width="1280" height="640" fill="{BG}"/>')
    h, y = 100, 212
    size = h / .686
    word = FACES['name'].shape('max Nexus')[1] * size / FACES['name'].units
    x = (1280 - 106 * h / 100 - 6 - word) / 2
    w, line = mark(svg, x, y, h, tails=(0, 12))
    svg.text(x + w + 6, y + h, 'max Nexus', size, 'name')
    svg.add(f'<path d="M0 {line:.2f}H{x + SLANT * 55 * h / 100 + 1:.2f}M{x + w + word + 36:.2f} {line:.2f}H1280" stroke="{LINE}" stroke-width="{5.5 * h / 100:.2f}"/>')
    svg.text(640, 424, 'Automate communication, not agent intelligence.', 34, 'text', INK, 'middle')
    svg.text(640, 478, 'ChatGPT, Claude Code and Codex on your own computer', 26, 'text', SOFT, 'middle')
    svg.save('social-preview.svg')


def workflows(t, name):
    svg = Svg(1100, 744, t('The three workflows of Vmax Nexus', 'Ba cách làm việc của Vmax Nexus'), t(
        'One: ChatGPT gives the request to Codex, which does everything. Two: the same with Claude. Three: Claude researches and plans, Codex carries out. '
        'The last line of Claude decides: done goes to ChatGPT, codex sends the result of Codex to ChatGPT, codex_return brings it back to Claude for another round. ChatGPT reviews at the end.',
        'Một: ChatGPT giao yêu cầu cho Codex làm trọn. Hai: tương tự với Claude. Ba: Claude nghiên cứu và lập kế hoạch, Codex thực thi. '
        'Dòng cuối của Claude quyết định: done về ChatGPT, codex đưa kết quả của Codex về ChatGPT, codex_return đưa kết quả về Claude cho vòng tiếp theo. Cuối cùng ChatGPT xem lại.'))
    ask, review = ('ChatGPT', t('your request', 'yêu cầu của bạn')), ('ChatGPT', t('final review', 'xem lại lần cuối'))
    H, L, R = 78, 48, 872
    s = SLANT * H / 2
    a, b, c, d = 292, 520, 552, 780  # Claude and Codex of the third way; one agent alone takes the room of both
    svg.wire('M48 46H92', head=False)
    svg.text(106, 52, t('Vmax Nexus: carries every message, keeps every session', 'Vmax Nexus: chuyển mọi tin nhắn, giữ mọi phiên làm việc'), 18, fill=SOFT)

    def head(n, y, title, note):
        svg.add(f'<path d="M48 {y}H1052" stroke="{EDGE}"/>')
        svg.text(48, y + 42, str(n), 26, 'bold', LINE)
        w = svg.text(78, y + 42, title, 26, 'bold')
        svg.text(1052, y + 42, note, 18, fill=SOFT, anchor='end', fit=950 - w)

    def ends(y):
        svg.piece('chatgpt', L, y, 180, H, *ask)
        svg.piece('chatgpt', R, y, 180, H, *review)

    for n, kind, y, title, note, does in (
        (1, 'codex', 78, t('Codex does it all', 'Codex làm trọn'), t('Mostly code, fixes and tests', 'Chủ yếu là mã, sửa lỗi, kiểm thử'), t('researches, codes, tests, reports', 'nghiên cứu, viết mã, kiểm thử, báo cáo')),
        (2, 'claude', 250, t('Claude does it all', 'Claude làm trọn'), t('Research, writing, interfaces, or code', 'Nghiên cứu, viết, giao diện, hoặc mã'), t('researches, writes, codes, reports', 'nghiên cứu, viết, lập trình, báo cáo')),
    ):
        head(n, y, title, note)
        ends(y + 68)
        svg.piece(kind, a, y + 68, d - a, H, kind.capitalize(), does)
        m = y + 68 + H / 2
        svg.wire(f'M{L + 180 - s + 4:g} {m:g}H{a + s - 5:g}')
        svg.wire(f'M{d - s + 4:g} {m:g}H{R + s - 5:g}')

    y = 422
    head(3, y, t('Claude plans, Codex carries out', 'Claude lập kế hoạch, Codex thực thi'), t('The last line of Claude decides the route', 'Dòng cuối của Claude quyết định đường đi'))
    y += 136
    m = y + H / 2
    ends(y)
    svg.piece('claude', a, y, b - a, H, 'Claude', t('researches, plans', 'nghiên cứu, kế hoạch'), small=16)
    svg.piece('codex', c, y, d - c, H, 'Codex', t('builds, tests', 'thực thi, kiểm thử'))
    svg.wire(f'M{L + 180 - s + 4:g} {m:g}H{a + s - 5:g}')
    svg.wire(f'M{b - s + 4:g} {m:g}H{c + s - 5:g}')
    svg.wire(f'M{d - s + 4:g} {m:g}H{R + s - 5:g}')
    svg.text((d + R) / 2, m + 25, 'VMAX: codex', 15, 'code', LINE, 'middle')
    ca, cb, cr = (a + b) / 2, (c + d) / 2, R + 90
    svg.wire(f'M{ca - 15:g} {y - 4:g}V{y - 30}H{cr:g}V{y - 5}')
    w = svg.text(ca + 6, y - 42, 'VMAX: done', 15, 'code', LINE)
    svg.text(ca + 18 + w, y - 42, t('Claude is finished', 'Claude đã xong việc'), 17, fill=SOFT)
    svg.wire(f'M{cb - 15:g} {y + H + 4:g}V{y + H + 40}H{ca + 15:g}V{y + H + 5}')
    w = svg.text(ca + 15, y + H + 70, 'VMAX: codex_return', 15, 'code', LINE)
    svg.text(ca + 27 + w, y + H + 70, t('the result comes back to Claude for another round', 'kết quả về lại Claude cho vòng tiếp theo'), 17, fill=SOFT)
    svg.save(name)


def workflows_small(t, name):
    svg = Svg(400, 1276, t('The three workflows of Vmax Nexus', 'Ba cách làm việc của Vmax Nexus'))
    ask, review = ('ChatGPT', t('your request', 'yêu cầu của bạn')), ('ChatGPT', t('final review', 'xem lại lần cuối'))
    H, X, W, C = 62, 60, 232, 176
    svg.wire('M24 34H52', head=False)
    svg.text(62, 39, t('Vmax Nexus carries every message', 'Vmax Nexus chuyển mọi tin nhắn'), 15.5, fill=SOFT, fit=320)

    def head(n, y, title, note):
        svg.add(f'<path d="M24 {y}H376" stroke="{EDGE}"/>')
        svg.text(24, y + 34, str(n), 20, 'bold', LINE)
        svg.text(46, y + 34, title, 20, 'bold', fit=330)
        svg.text(46, y + 57, note, 15, fill=SOFT, fit=330)

    for n, kind, y, title, note, does in (
        (1, 'codex', 58, t('Codex does it all', 'Codex làm trọn'), t('Mostly code, fixes and tests', 'Chủ yếu là mã, sửa lỗi, kiểm thử'), t('codes, tests, reports', 'viết mã, kiểm thử')),
        (2, 'claude', 398, t('Claude does it all', 'Claude làm trọn'), t('Research, writing, interfaces, or code', 'Nghiên cứu, viết, giao diện, hoặc mã'), t('researches, writes, codes', 'nghiên cứu, viết, lập trình')),
    ):
        head(n, y, title, note)
        y += 76
        svg.piece('chatgpt', X, y, W, H, *ask, size=18, small=15)
        svg.piece(kind, X, y + 92, W, H, kind.capitalize(), does, size=18, small=15)
        svg.piece('chatgpt', X, y + 184, W, H, *review, size=18, small=15)
        svg.wire(f'M{C} {y + H + 2}V{y + 88}')
        svg.wire(f'M{C} {y + 92 + H + 2}V{y + 180}')

    y = 738
    head(3, y, t('Claude plans, Codex carries out', 'Claude lập kế hoạch, Codex làm'), t('The last line of Claude decides the route', 'Dòng cuối của Claude quyết định đường đi'))
    y += 76
    step = 96
    svg.piece('chatgpt', X, y, W, H, *ask, size=18, small=15)
    svg.piece('claude', X, y + step, W, H, 'Claude', t('researches, plans', 'nghiên cứu, kế hoạch'), size=18, small=15)
    svg.piece('codex', X, y + 2 * step, W, H, 'Codex', t('builds, tests', 'thực thi, kiểm thử'), size=18, small=15)
    svg.piece('chatgpt', X, y + 3 * step, W, H, *review, size=18, small=15)
    for i in range(3):
        svg.wire(f'M{C} {y + i * step + H + 2}V{y + (i + 1) * step - 4}')
    s = SLANT * H / 2
    ya, yb, yc = y + step + H / 2, y + 2 * step + H / 2, y + 3 * step + H / 2
    svg.wire(f'M{X + W - s + 4:g} {yb:g}H304V{ya:g}H{X + W - s + 6:g}')
    svg.wire(f'M{X + s - 4:g} {ya:g}H36V{yc:g}H{X + s - 5:g}')
    svg.text(46, y + 2 * step - 12, 'done', 14, 'code', LINE)
    svg.text(C + 12, y + 3 * step - 12, 'codex', 14, 'code', LINE)
    svg.text(C + 12, y + 2 * step - 12, 'codex_return', 14, 'code', LINE, fit=112)
    for i, (word, meaning) in enumerate((('done', t('Claude is finished', 'Claude đã xong việc')), ('codex', t('result goes to ChatGPT', 'kết quả về ChatGPT')),
                                         ('codex_return', t('result goes back to Claude', 'kết quả về lại Claude')))):
        svg.text(24, y + 3 * step + H + 34 + i * 24, word, 14, 'code', LINE)
        svg.text(142, y + 3 * step + H + 34 + i * 24, meaning, 15, fill=SOFT, fit=236)
    svg.save(name)


def architecture(t, name):
    svg = Svg(1100, 760, t('How Vmax Nexus fits together', 'Vmax Nexus kết nối như thế nào'), t(
        'On your computer Claude Code and Codex work in your own sessions. Nexus is a thin line below them. It reaches a session in the open VS Code window, or runs the same session in the background. '
        'ChatGPT reaches Nexus through Desktop Commander.',
        'Trên máy bạn, Claude Code và Codex làm việc trong phiên của chính bạn. Nexus là đường mảnh bên dưới. Nexus đưa tin vào phiên trong cửa sổ VS Code đang mở, hoặc chạy chính phiên đó ở nền. '
        'ChatGPT đến Nexus qua Desktop Commander.'))
    svg.add(f'<rect x="40" y="32" width="1020" height="484" rx="12" fill="{PANEL}" stroke="{EDGE}"/>')
    svg.text(550, 66, t('Your computer', 'Máy của bạn'), 18, fill=SOFT, anchor='middle')
    own = t('your session, model and tools', 'phiên, model và công cụ của bạn'), t('your skills and permissions', 'skill và quyền của bạn')
    svg.piece('claude', 116, 88, 404, 128, 'Claude Code', *own, size=29, small=18)
    svg.piece('codex', 580, 88, 404, 128, 'Codex', *own, size=29, small=18)
    Y = 392
    for x, via in ((196, t('through vmax-bridge', 'qua vmax-bridge')), (598, t('through its queue', 'qua hàng đợi gốc'))):
        svg.wire(f'M{x} {Y - 8}V222', both=True)
        svg.text(x + 16, 280, t('Window open', 'Cửa sổ đang mở'), 18, 'bold', fit=160)
        svg.text(x + 16, 305, t('live in VS Code,', 'hiện ở VS Code,'), 17, fill=SOFT, fit=165)
        svg.text(x + 16, 328, via, 17, fill=SOFT, fit=165)
        svg.wire(f'M{x + 184} {Y - 8}V222', dash=True, both=True)
        svg.text(x + 200, 280, t('No window', 'Không có cửa sổ'), 18, 'bold', fit=160)
        svg.text(x + 200, 305, t('same session,', 'vẫn phiên đó,'), 17, fill=SOFT, fit=165)
        svg.text(x + 200, 328, t('in the background', 'chạy ở nền'), 17, fill=SOFT, fit=165)
    svg.add(f'<path d="M1 {Y}H1099" stroke="{LINE}" stroke-width="7"/>')
    svg.text(84, 432, 'Vmax Nexus', 26, 'bold', LINE)
    svg.text(84, 462, t('Carries messages word for word', 'Chuyển nguyên văn mọi tin nhắn'), 18, fit=440)
    svg.text(84, 488, t('Keeps queue, history and session links here', 'Giữ hàng đợi, lịch sử và phiên ngay trên máy'), 18, fit=440)
    svg.text(590, 436, t('Calls no model, plans nothing itself', 'Không gọi model, không tự lập kế hoạch'), 18, fit=440)
    svg.text(590, 462, t('Adds no rules, limits or permissions', 'Không thêm luật, giới hạn hay quyền'), 18, fit=440)
    svg.text(590, 488, t('Sends only on your subscription', 'Chỉ gửi khi dùng gói subscription của bạn'), 18, fit=440)
    svg.wire(f'M550 544V{Y + 8}')
    svg.add(f'<rect x="436" y="544" width="228" height="42" rx="6" fill="{BG}" stroke="{SOFT}"/>')
    svg.text(550, 571, 'Desktop Commander', 18, 'bold', anchor='middle', fit=210)
    svg.text(684, 571, t('remote connection to your computer', 'kết nối từ xa đến máy của bạn'), 17, fill=SOFT)
    svg.wire('M550 586V613')
    svg.piece('chatgpt', 350, 616, 400, 108, 'ChatGPT', t('takes your request,', 'nhận yêu cầu,'), t('reviews the result', 'xem lại kết quả'), size=29, small=18)
    svg.save(name)


def architecture_small(t, name):
    svg = Svg(400, 730, t('How Vmax Nexus fits together', 'Vmax Nexus kết nối như thế nào'))
    svg.add(f'<rect x="14" y="14" width="372" height="512" rx="10" fill="{PANEL}" stroke="{EDGE}"/>')
    svg.text(200, 40, t('Your computer', 'Máy của bạn'), 15.5, fill=SOFT, anchor='middle')
    svg.piece('claude', 24, 56, 171, 84, 'Claude', t('your session', 'phiên của bạn'), size=20, small=15)
    svg.piece('codex', 205, 56, 171, 84, 'Codex', t('your session', 'phiên của bạn'), size=20, small=15)
    Y = 212
    for x, y in ((84, 160), (232, 316)):
        svg.wire(f'M{x} {Y - 6}V146', both=True)
        svg.wire(f'M{y} {Y - 6}V146', dash=True, both=True)
    svg.add(f'<path d="M1 {Y}H399" stroke="{LINE}" stroke-width="5"/>')
    svg.text(38, 246, 'Vmax Nexus', 21, 'bold', LINE)
    for i, line in enumerate((t('Carries messages word for word', 'Chuyển nguyên văn mọi tin nhắn'), t('Keeps queue, history, session links', 'Giữ hàng đợi, lịch sử và phiên'),
                              t('Calls no model, plans nothing itself', 'Không gọi model, không tự lên kế hoạch'), t('Adds no rules, limits or permissions', 'Không thêm luật, giới hạn hay quyền'),
                              t('Sends only on your subscription', 'Chỉ gửi khi dùng gói subscription'))):
        svg.text(38, 273 + i * 24, line, 15.5, fit=334)
    svg.add(f'<path d="M38 389H362" stroke="{EDGE}"/>')
    svg.wire('M38 412H66', head=False)
    svg.text(78, 417, t('Window open', 'Cửa sổ đang mở'), 16, 'bold')
    svg.text(78, 439, t('live in VS Code, through vmax-bridge', 'hiện ở VS Code, qua vmax-bridge'), 15, fill=SOFT, fit=296)
    svg.text(78, 459, t('(Claude) or its own queue (Codex)', '(Claude) hoặc hàng đợi gốc (Codex)'), 15, fill=SOFT, fit=296)
    svg.wire('M38 483H66', dash=True, head=False)
    svg.text(78, 488, t('No window', 'Không có cửa sổ'), 16, 'bold')
    svg.text(78, 509, t('same session, in the background', 'vẫn phiên đó, chạy ở nền'), 15, fill=SOFT, fit=296)
    svg.wire('M200 526V546M200 580V606', head=False)
    svg.add(f'<rect x="110" y="546" width="180" height="34" rx="5" fill="{BG}" stroke="{SOFT}"/>')
    svg.text(200, 568.5, 'Desktop Commander', 15.5, 'bold', anchor='middle', fit=170)
    svg.piece('chatgpt', 70, 606, 260, 96, 'ChatGPT', t('takes your request,', 'nhận yêu cầu,'), t('reviews the result', 'xem lại kết quả'), size=20, small=15)
    svg.save(name)


if __name__ == '__main__':
    fonts = Path(sys.argv[1])
    A, J = fonts / 'Archivo.ttf', fonts / 'JBM.ttf'
    FACES = {
        'text': Face(A, wght=460, wdth=100),
        'bold': Face(A, wght=700, wdth=104),
        'name': Face(A, wght=640, wdth=114),
        'code': Face(J, wght=560),
    }
    logo()
    for i, tag in enumerate(('', '.vi')):
        t = lambda *words: words[i]
        for draw, name in ((workflows, 'workflows'), (workflows_small, 'workflows-small'), (architecture, 'architecture'), (architecture_small, 'architecture-small')):
            draw(t, name + tag + '.svg')
