// Turns published augment tooltips into short plain text, one effect per line.
const entities = {nbsp:' ', amp:'&', lt:'<', gt:'>', quot:'"', '#39':"'", '#x27':"'"};
const chosen = '선택한 스킬';
const decode = text => text.replace(/&(nbsp|amp|lt|gt|quot|#39|#x27);/g, (_, name) => entities[name]);
const tidy = text => text.split('\n').map(line => line.replace(/\s+/g, ' ').replace(/ ([.,])/g, '$1').trim()).filter(Boolean).join('\n')
  .replaceAll(chosen + ' 스킬 가속', chosen + '의 스킬 가속').replaceAll(chosen + ' 스킬', chosen);

function plain(markup, key) {
  const slot = key?.match(/_([QWER])$/)?.[1];
  return decode(markup
    .replace(/<flavorText>[\s\S]*?<\/flavorText>/gi, '')
    // A gold question mark stands for the key of the ability the augment applies to.
    .replace(/<font color=['"]#F0C200['"]>\s*\?\s*<\/font>/gi, slot ?? chosen)
    .replace(/<li>/gi, '\n• ').replace(/<br\s*\/?>|<\/li>/gi, '\n').replace(/<[^>]+>/g, ''))
    // Below a ruler, the game lists only what the player has gathered so far.
    .split(/-{6,}/)[0]
    // So do lines such as "입힌 피해량: ?" and "총 ?의 피해를 입혔습니다."
    .split('\n').filter(line => !line.includes('?') || /^\s*(?:퀘스트|보상):/.test(line) ||
      !(/^[^.]{1,40}:[^.]*$/.test(line.trim()) || /[었았혔했]습니다/.test(line))).join('\n');
}

// Values the source could not resolve arrive as question marks. Leave them out rather than guess.
const withoutUnknowns = text => text
  .replace(/ ?\([^()]*\?[^()]*\)/g, '')
  .replace(/(\S)(?:을|를|이|가) \?%?, /g, '$1 및 ')
  .replace(/(?:\d+\s*\+\s*)?\?개/g, '여러 개').replace(/\?(?:회|번)/g, '여러 번')
  .replace(/의 \?%?만큼/g, '의 일부만큼').replace(/^\?%?만큼 /gm, '')
  .replace(/\?%?의 /g, '').replace(/(을|를|이|가) \?%? /g, '$1 ');

function readable(text) {
  const cleaned = tidy(withoutUnknowns(text));
  return cleaned.length > 3 && !cleaned.includes('?') ? cleaned : '';
}

// `partial` means that a number belonging to the effect itself is missing.
export function augmentEffect({key, tooltip, desc}) {
  const full = plain(tooltip || '', key);
  const text = readable(full) || readable(plain(desc || '', key));
  return {text, partial: !text || full.includes('?')};
}

// arammayhem.com shows the effect between the augment name and the update time.
export function augmentPageEffect(html) {
  const block = html.match(/<\/h1>([\s\S]*?)<time\b/)?.[1];
  if (!block) return {text:'', partial:true};
  const raw = decode(block.replace(/^\s*<span data-slot="badge"[^>]*>[^<]*<\/span>/, '').replace(/<\/(?:p|div|li)>|<br\s*\/?>/g, '\n').replace(/<[^>]+>/g, ''))
    .split(/\d+\.\d+ 패치 변경 사항/)[0].replace(/일정 수의/g, '?');
  const text = readable(raw);
  return {text: text.length <= 700 ? text : '', partial: !text || raw.includes('?')};
}

// The second source is worth showing only where it says more than the in-game text.
export function addsDetail(base, other) {
  if (!other?.text) return false;
  if (!base?.text) return true;
  const numbers = text => text.match(/\d+(?:\.\d+)?/g)?.length ?? 0;
  return base.partial && !other.partial && (numbers(other.text) > numbers(base.text) ||
    (!numbers(base.text) && other.text.includes('비례') && !base.text.includes('비례')));
}
