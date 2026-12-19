/**
 * menu-i18n.js — foobar2000 原生菜单（主菜单 / 右键菜单）跟随主题语言
 * 原生菜单文本是英文，插件只自带极少中文；这里按英文原文查表翻译（zh / ja / ko，zh-TW 由简体转换）。
 * 表里没有的项原样显示，并记入「未翻译」列表；用户可在 设置 → 菜单翻译 里自行补译，立即生效。
 */
(function () {
  'use strict';

  var KEY = 'fp_menu_tr';

  // 英文原文 | 简体中文 | 日本語 | 한국어
  var RAW = [
    'File|文件|ファイル|파일',
    'Open...|打开...|開く...|열기...',
    'Open audio CD...|打开音频 CD...|オーディオ CD を開く...|오디오 CD 열기...',
    'Add files...|添加文件...|ファイルを追加...|파일 추가...',
    'Add folder...|添加文件夹...|フォルダーを追加...|폴더 추가...',
    'Add location...|添加位置...|場所を追加...|위치 추가...',
    'New playlist|新建播放列表|新しいプレイリスト|새 재생목록',
    'Load playlist...|载入播放列表...|プレイリストを読み込む...|재생목록 불러오기...',
    'Save playlist...|保存播放列表...|プレイリストを保存...|재생목록 저장...',
    'Previous playlist|上一个播放列表|前のプレイリスト|이전 재생목록',
    'Next playlist|下一个播放列表|次のプレイリスト|다음 재생목록',
    'Remove playlist|删除播放列表|プレイリストを削除|재생목록 삭제',
    'Rename playlist|重命名播放列表|プレイリスト名を変更|재생목록 이름 바꾸기',
    'Save all playlists...|保存所有播放列表...|すべてのプレイリストを保存...|모든 재생목록 저장...',
    'Open SA-CD...|打开 SA-CD...|SA-CD を開く...|SA-CD 열기...',
    'Preferences|首选项|環境設定|환경설정',
    'Preferences...|首选项...|環境設定...|환경설정...',
    'Reset configuration|重置配置|設定をリセット|설정 초기화',
    'Save configuration|保存配置|設定を保存|설정 저장',
    'Browse configuration folder|浏览配置文件夹|設定フォルダーを開く|설정 폴더 열기',
    'Restart|重启|再起動|다시 시작',
    'Exit|退出|終了|종료',
    'Edit|编辑|編集|편집',
    'Undo|撤销|元に戻す|실행 취소',
    'Redo|重做|やり直し|다시 실행',
    'Clear|清空|クリア|지우기',
    'Select all|全选|すべて選択|모두 선택',
    'Selection|所选项|選択項目|선택 항목',
    'Remove|移除|削除|제거',
    'Crop|裁剪（只保留所选）|切り取り（選択のみ残す）|자르기(선택만 남김)',
    'Sort|排序|並べ替え|정렬',
    'Sort by...|排序方式...|並べ替え方法...|정렬 기준...',
    'Randomize|随机排序|ランダム化|무작위 정렬',
    'Reverse|反转|逆順|역순',
    'Sort by album|按专辑排序|アルバム順|앨범순',
    'Sort by artist|按艺术家排序|アーティスト順|아티스트순',
    'Sort by file path|按文件路径排序|ファイルパス順|파일 경로순',
    'Sort by title|按标题排序|タイトル順|제목순',
    'Sort by track number|按音轨号排序|トラック番号順|트랙 번호순',
    'Search|搜索|検索|검색',
    'Remove duplicates|移除重复项|重複を削除|중복 항목 제거',
    'Remove dead items|移除失效项|無効な項目を削除|없는 항목 제거',
    'View|视图|表示|보기',
    'Always on Top|始终置顶|常に手前に表示|항상 위에 표시',
    'Visualizations|可视化|ビジュアライゼーション|시각화',
    'Oscilloscope|示波器|オシロスコープ|오실로스코프',
    'Peak Meter|峰值表|ピークメーター|피크 미터',
    'Spectrogram|声谱图|スペクトログラム|스펙트로그램',
    'Spectrum|频谱|スペクトラム|스펙트럼',
    'VU Meter|VU 表|VU メーター|VU 미터',
    'DSP|DSP|DSP|DSP',
    'Equalizer|均衡器|イコライザー|이퀄라이저',
    'Activate|激活|アクティブ化|활성화',
    'Hide|隐藏|非表示|숨기기',
    'Activate or hide|激活或隐藏|アクティブ化／非表示|활성화/숨기기',
    'Show now playing|显示正在播放|再生中の曲を表示|재생 중인 곡 표시',
    'Show now playing in playlist|在播放列表中显示正在播放|プレイリストで再生中の曲を表示|재생목록에서 재생 중인 곡 표시',
    'Console|控制台|コンソール|콘솔',
    'Internet Radio|网络电台|インターネットラジオ|인터넷 라디오',
    'Playlist Manager|播放列表管理器|プレイリストマネージャー|재생목록 관리자',
    'Playlist Search|播放列表搜索|プレイリスト検索|재생목록 검색',
    'Audio Lens: Next preset|Audio Lens：下一个预设|Audio Lens：次のプリセット|Audio Lens: 다음 프리셋',
    'Audio Lens: Previous preset|Audio Lens：上一个预设|Audio Lens：前のプリセット|Audio Lens: 이전 프리셋',
    'Audio Lens Compare|Audio Lens 对比|Audio Lens 比較|Audio Lens 비교',
    'Switch to playlist|切换到播放列表|プレイリストに切り替え|재생목록으로 전환',
    'Flowin|浮动窗口|フローティングウィンドウ|플로팅 창',
    'New flowin|新建浮动窗口|新しいフローティングウィンドウ|새 플로팅 창',
    'Show all|全部显示|すべて表示|모두 표시',
    'Close all|全部关闭|すべて閉じる|모두 닫기',
    'Active|活动|アクティブ|활성',
    'Show|显示|表示|표시',
    'Show on startup|启动时显示|起動時に表示|시작 시 표시',
    'Always on top|始终置顶|常に手前に表示|항상 위에 표시',
    'Bring to top|置于最前|最前面に移動|맨 앞으로',
    'No window frame|无边框|枠なし|테두리 없음',
    'No window frame (slient)|无边框（静默）|枠なし（サイレント）|테두리 없음(무음)',
    'Snap to screen edge|吸附屏幕边缘|画面端に吸着|화면 가장자리에 붙이기',
    'Auto hide when snapped|吸附后自动隐藏|吸着時に自動で隠す|붙이면 자동 숨김',
    'Snap|吸附|吸着|붙이기',
    'Reset position|重置位置|位置をリセット|위치 초기화',
    'Edit mode|编辑模式|編集モード|편집 모드',
    'Info|信息|情報|정보',
    'Delete|删除|削除|삭제',
    'Show flowin and hide main window|显示浮动窗口并隐藏主窗口|フローティングを表示しメインを隠す|플로팅 창 표시 및 주 창 숨기기',
    'Close flowin and activate main window|关闭浮动窗口并激活主窗口|フローティングを閉じメインを表示|플로팅 창 닫고 주 창 활성화',
    'Default User Interface|默认用户界面|既定のユーザーインターフェース|기본 사용자 인터페이스',
    'Playback|播放|再生|재생',
    'Stop|停止|停止|정지',
    'Pause|暂停|一時停止|일시정지',
    'Play|播放|再生|재생',
    'Play or pause|播放或暂停|再生／一時停止|재생/일시정지',
    'Previous|上一首|前へ|이전',
    'Next|下一首|次へ|다음',
    'Random|随机|ランダム|무작위',
    'Seek|跳转|シーク|탐색',
    'Volume|音量|音量|볼륨',
    'Up|增大|上げる|올리기',
    'Down|减小|下げる|내리기',
    'Mute|静音|ミュート|음소거',
    'Order|播放顺序|再生順序|재생 순서',
    'Default|默认|既定|기본',
    'Repeat (playlist)|重复（播放列表）|リピート（プレイリスト）|반복(재생목록)',
    'Repeat (track)|重复（单曲）|リピート（1曲）|반복(한 곡)',
    'Shuffle (tracks)|随机（曲目）|シャッフル（トラック）|셔플(트랙)',
    'Shuffle (albums)|随机（专辑）|シャッフル（アルバム）|셔플(앨범)',
    'Shuffle (folders)|随机（文件夹）|シャッフル（フォルダー）|셔플(폴더)',
    'Stop after current|播完当前曲目后停止|現在の曲の後で停止|현재 곡 후 정지',
    'Playback follows cursor|播放跟随光标|再生がカーソルに追従|재생이 커서를 따름',
    'Cursor follows playback|光标跟随播放|カーソルが再生に追従|커서가 재생을 따름',
    'ReplayGain|ReplayGain（回放增益）|ReplayGain（リプレイゲイン）|ReplayGain(리플레이게인)',
    'Disable|禁用|無効|사용 안 함',
    'Set to track|设为音轨增益|トラックに設定|트랙 기준으로 설정',
    'Set to album|设为专辑增益|アルバムに設定|앨범 기준으로 설정',
    'Set to track/album by playback order|按播放顺序选择音轨/专辑增益|再生順序でトラック/アルバムを選択|재생 순서에 따라 트랙/앨범 선택',
    'Reshuffle|重新随机|再シャッフル|다시 셔플',
    'DSP settings|DSP 设置|DSP 設定|DSP 설정',
    'Remove now playing track from playlist|从播放列表移除正在播放的曲目|再生中の曲をプレイリストから削除|재생 중인 곡을 재생목록에서 제거',
    'Device|输出设备|出力デバイス|출력 장치',
    'Null Output|空输出|ヌル出力|널 출력',
    'Library|媒体库|ライブラリ|라이브러리',
    'Album List|专辑列表|アルバムリスト|앨범 목록',
    'ReFacets|ReFacets|ReFacets|ReFacets',
    'Configure|配置|設定|구성',
    'Rescan folders|重新扫描文件夹|フォルダーを再スキャン|폴더 다시 검색',
    'Help|帮助|ヘルプ|도움말',
    'Check for new foobar2000 versions|检查 foobar2000 新版本|foobar2000 の新バージョンを確認|foobar2000 새 버전 확인',
    'Check for updated components|检查组件更新|コンポーネントの更新を確認|구성 요소 업데이트 확인',
    'Frequently asked questions|常见问题|よくある質問|자주 묻는 질문',
    'Title formatting help|标题格式帮助|タイトル書式のヘルプ|제목 서식 도움말',
    'Search query syntax|搜索语法|検索クエリの構文|검색 쿼리 구문',
    'Online troubleshooter|在线故障排除|オンライントラブルシューター|온라인 문제 해결',
    'About|关于|バージョン情報|정보',
    'Add to playback queue|添加到播放队列|再生キューに追加|재생 대기열에 추가',
    'Open containing folder|打开所在文件夹|フォルダーを開く|포함된 폴더 열기',
    'Tagging|标签|タグ付け|태그',
    'Get tags from freedb|从 freedb 获取标签|freedb からタグを取得|freedb에서 태그 가져오기',
    'Get tags from MusicBrainz (by TOC)|从 MusicBrainz 获取标签（按 TOC）|MusicBrainz からタグを取得（TOC）|MusicBrainz에서 태그 가져오기(TOC)',
    'Get tags from MusicBrainz (by artist & album)|从 MusicBrainz 获取标签（按艺术家和专辑）|MusicBrainz からタグを取得（アーティスト＆アルバム）|MusicBrainz에서 태그 가져오기(아티스트 및 앨범)',
    'Get tags from MusicBrainz (by MB album ID)|从 MusicBrainz 获取标签（按专辑 ID）|MusicBrainz からタグを取得（アルバム ID）|MusicBrainz에서 태그 가져오기(앨범 ID)',
    'Get tags from MusicBrainz (by MB release group ID)|从 MusicBrainz 获取标签（按发行组 ID）|MusicBrainz からタグを取得（リリースグループ ID）|MusicBrainz에서 태그 가져오기(릴리스 그룹 ID)',
    'Add TOC to MusicBrainz|将 TOC 添加到 MusicBrainz|MusicBrainz に TOC を追加|MusicBrainz에 TOC 추가',
    'Sanitize tags...|清理标签...|タグを整理...|태그 정리...',
    'Reload info from file(s)|从文件重新载入信息|ファイルから情報を再読み込み|파일에서 정보 다시 읽기',
    'Reload info from file(s) if changed|文件有变化时重新载入信息|変更時にファイルから情報を再読み込み|변경된 경우 파일에서 정보 다시 읽기',
    'Rewrite file tags|重写文件标签|ファイルタグを書き直す|파일 태그 다시 쓰기',
    'Remove tags from file(s)|移除文件标签|ファイルからタグを削除|파일에서 태그 제거',
    'Attach pictures|附加图片|画像を添付|이미지 첨부',
    'Front cover|封面|表カバー|앞표지',
    'Back cover|封底|裏カバー|뒤표지',
    'Disc|碟片|ディスク|디스크',
    'Icon|图标|アイコン|아이콘',
    'Artist|艺术家|アーティスト|아티스트',
    'Batch attach pictures|批量附加图片|画像を一括添付|이미지 일괄 첨부',
    'Remove pictures|移除图片|画像を削除|이미지 제거',
    'Remove all pictures|移除所有图片|すべての画像を削除|모든 이미지 제거',
    'File Operations|文件操作|ファイル操作|파일 작업',
    'Copy to...|复制到...|コピー先...|복사 대상...',
    'Move to...|移动到...|移動先...|이동 대상...',
    'Rename to...|重命名为...|名前の変更...|이름 바꾸기...',
    'Link to...|链接到...|リンク先...|링크 대상...',
    'Delete file|删除文件|ファイルを削除|파일 삭제',
    'Convert|转换|変換|변환',
    'Quick convert|快速转换|クイック変換|빠른 변환',
    '[default]|[默认]|[既定]|[기본]',
    '[last used]|[上次使用]|[前回使用]|[마지막 사용]',
    'Utilities|工具|ユーティリティ|유틸리티',
    'Write APL link files|写入 APL 链接文件|APL リンクファイルを書き込む|APL 링크 파일 쓰기',
    'Edit cuesheet|编辑 CUE 表|キューシートを編集|큐시트 편집',
    'Remove embedded cuesheet(s)|移除内嵌 CUE 表|埋め込みキューシートを削除|내장 큐시트 제거',
    'Optimize file layout|优化文件布局|ファイル構造を最適化|파일 구조 최적화',
    'Optimize file layout + minimize file size|优化文件布局并最小化体积|ファイル構造を最適化しサイズを最小化|파일 구조 최적화 및 크기 최소화',
    'Send to playlist...|发送到播放列表...|プレイリストに送る...|재생목록으로 보내기...',
    'Verify integrity|校验完整性|整合性を検証|무결성 검사',
    'Verify album with AccurateRip|用 AccurateRip 校验专辑|AccurateRip でアルバムを検証|AccurateRip으로 앨범 검증',
    'Save as playlist...|另存为播放列表...|プレイリストとして保存...|재생목록으로 저장...',
    'Decoding speed test|解码速度测试|デコード速度テスト|디코딩 속도 테스트',
    'Create Album List view from these items|用这些项创建专辑列表视图|これらの項目からアルバムリストビューを作成|이 항목으로 앨범 목록 보기 만들기',
    'Scan per-file track gain|按文件扫描音轨增益|ファイルごとにトラックゲインをスキャン|파일별 트랙 게인 검사',
    'Scan as a single album|作为单张专辑扫描|1 枚のアルバムとしてスキャン|하나의 앨범으로 검사',
    'Scan as albums (by tags)|按专辑扫描（依标签）|アルバムとしてスキャン（タグ別）|앨범별 검사(태그 기준)',
    'Scan as albums (by folders)|按专辑扫描（依文件夹）|アルバムとしてスキャン（フォルダー別）|앨범별 검사(폴더 기준)',
    'Remove ReplayGain information from files|移除文件中的 ReplayGain（回放增益）信息|ファイルから ReplayGain（リプレイゲイン）情報を削除|파일에서 ReplayGain(리플레이게인) 정보 제거',
    'Copy name|复制文件名到剪贴板|ファイル名をクリップボードにコピー|파일 이름을 클립보드에 복사',
    'Copy names|复制文件名到剪贴板|ファイル名をクリップボードにコピー|파일 이름을 클립보드에 복사',
    'Copy|复制文件到剪贴板|ファイルをクリップボードにコピー|파일을 클립보드에 복사',
    'Collect|追加文件到剪贴板|ファイルをクリップボードに追加|파일을 클립보드에 추가',
    'Delete files|删除文件|ファイルを削除|파일 삭제',
    'Analyze (add to cache)|分析（加入缓存）|解析（キャッシュに追加）|분석(캐시에 추가)',
    'Remove from cache|从缓存移除|キャッシュから削除|캐시에서 제거',
    'Compare|对比|比較|비교',
    'Properties|属性|プロパティ|속성'
  ];

  var TABLE = {};
  RAW.forEach(function (ln) {
    var p = ln.split('|');
    TABLE[p[0]] = { zh: p[1], ja: p[2], ko: p[3] };
  });

  // 带数字的批量项：Back by 5 seconds / Ahead by 1 minute / Set to -3 dB
  var UNIT = {
    zh: { second: '秒', minute: '分钟' },
    ja: { second: '秒', minute: '分' },
    ko: { second: '초', minute: '분' }
  };
  function pattern(s, lg) {
    var m = /^(Back|Ahead) by (\d+) (second|minute)s?$/.exec(s);
    if (m) {
      var u = UNIT[lg][m[3]], back = m[1] === 'Back';
      if (lg === 'zh') return (back ? '后退 ' : '前进 ') + m[2] + ' ' + u;
      if (lg === 'ja') return m[2] + ' ' + u + (back ? '戻る' : '進む');
      return m[2] + u + (back ? ' 뒤로' : ' 앞으로');
    }
    m = /^Set to (-?\d+) dB$/.exec(s);
    if (m) return (lg === 'zh' ? '设为 ' : lg === 'ja' ? '' : '') + m[1] + ' dB' + (lg === 'ja' ? ' に設定' : lg === 'ko' ? '로 설정' : '');
    return null;
  }

  function lang() {
    var l = (window.FPrismI18n && window.FPrismI18n.lang) || 'zh';
    return l;
  }
  function baseLang(l) {
    if (l === 'zh' || l === 'zh-TW') return 'zh';
    if (l === 'ja' || l === 'ko') return l;
    return null;                      // en 与其他语言：保留原文
  }

  function store() { try { return window.FPrismStorage || localStorage; } catch (e) { return null; } }
  var ON_KEY = 'fb2k_menu_tr_on';
  function enabled() { try { var st = store(); return !!st && st.getItem(ON_KEY) === 'true'; } catch (e) { return false; } }
  var _custom = null;
  function loadCustom() {
    if (_custom) return _custom;
    _custom = {};
    try { var s = store(); var raw = s && s.getItem(KEY); if (raw) _custom = JSON.parse(raw) || {}; } catch (e) {}
    return _custom;
  }
  function saveCustom() { try { var s = store(); if (s) s.setItem(KEY, JSON.stringify(_custom || {})); } catch (e) {} }

  // 主题名 / 插件名 / 音频设备名：不翻译，也不列入「未翻译」
  function isProperName(k) {
    return /^\S+$/.test(k) && /[_\-]/.test(k)          // foorab-wui、Fprism_XY 这类单词主题名
      || / : /.test(k) || /\[exclusive\]$/i.test(k)       // 输出设备：Default : xxx、ASIO : xxx
      || /^(Audio Lens|WebView2|foo_|ReFacets)/i.test(k);   // 组件名
  }

  var _miss = {};                     // 本次运行见过但没有译文的原生项
  var _subs = [];

  // 不可用状态下原生菜单会给分组名加省略号（Selection...、Sort...）：去掉省略号查表，译文再补回
  function tr(label) {
    if (!label) return label;
    var m = /^(.*?[A-Za-z\)\]])\s*(\.\.\.|…)$/.exec(String(label));
    if (m && !TABLE[m[1] + m[2]] && !TABLE[m[0]]) {
      var base = tr1(m[1]);
      if (base !== m[1]) return base.replace(/(\.\.\.|…)$/, '') + m[2];
    }
    return tr1(label);
  }

  function tr1(label) {
    var raw = String(label);
    var lg = lang();
    var b = baseLang(lg);
    var key = raw.replace(/&&/g, '\u0001').replace(/&(?=\S)/g, '').replace(/\u0001/g, '&');
    var cu = enabled() ? loadCustom()[lg] : null;
    if (cu && cu[key]) return cu[key];
    if (!/[A-Za-z]/.test(key) || /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/.test(key)) return raw;
    if (lg === 'en') return raw;
    var hit = TABLE[key];
    var out = null;
    if (b && hit && hit[b]) out = hit[b];
    else if (b) out = pattern(key, b);
    if (out) {
      if (lg === 'zh-TW' && window.FPrismI18n && window.FPrismI18n.t) out = window.FPrismI18n.t(out);
      return out;
    }
    if (!hit && !_miss[key] && !isProperName(key)) { _miss[key] = 1; _subs.forEach(function (f) { try { f(); } catch (e) {} }); }
    return raw;
  }

  function untranslated() {
    var cu = loadCustom()[lang()] || {};
    return Object.keys(_miss).filter(function (k) { return !cu[k] && !isProperName(k); }).sort();
  }

  function setCustom(label, text) {
    var lg = lang();
    var c = loadCustom();
    if (!c[lg]) c[lg] = {};
    if (text) c[lg][label] = text; else delete c[lg][label];
    saveCustom();
  }

  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'); }

  function render(mount) {
    if (!mount) return;
    var lg = lang();
    var T = (window.FPrismI18n && window.FPrismI18n.t) || function (x) { return x; };
    var cu = loadCustom()[lg] || {};
    var todo = untranslated();
    var done = Object.keys(cu).sort();
    var html = '';
    if (lg === 'en') {
      html = '<div class="menu-tr-empty">' + esc(T('当前为英文界面，无需翻译菜单')) + '</div>';
    } else {
      html += '<div class="menu-tr-hint">' + esc(T('下列 foobar2000 菜单项暂无译文（打开过菜单才会出现）。填写后立即生效。')) + '</div>';
      if (!todo.length && !done.length) html += '<div class="menu-tr-empty">' + esc(T('暂无未翻译项')) + '</div>';
      todo.concat(done).forEach(function (k) {
        html += '<div class="menu-tr-row"><span class="menu-tr-src">' + esc(k) + '</span>' +
          '<input type="text" class="menu-tr-in" data-k="' + esc(k) + '" value="' + esc(cu[k] || '') + '"></div>';
      });
    }
    mount.innerHTML = html;
    Array.prototype.forEach.call(mount.querySelectorAll('.menu-tr-in'), function (inp) {
      inp.addEventListener('change', function () { setCustom(inp.getAttribute('data-k'), inp.value.trim()); });
    });
  }

  window.FPrismMenuI18n = {
    tr: tr,
    untranslated: untranslated,
    setCustom: setCustom,
    render: render,
    enabled: enabled,
    setEnabled: function (on) { try { var st = store(); if (st) st.setItem(ON_KEY, on ? 'true' : 'false'); } catch (e) {} },
    subscribe: function (f) { _subs.push(f); }
  };
})();
