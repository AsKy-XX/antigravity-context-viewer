'use strict';

const HAIDOU_TIERS = Object.freeze({
  1: Object.freeze({
    key: 'rare',
    roman: 'I',
    cn: '黑铁',
    shortCn: '黑铁',
    en: 'IRON',
    vStops: [
      ['0%', '#9DA5AD'],
      ['10%', '#89919A'],
      ['20%', '#757E87'],
      ['30%', '#67707A'],
      ['40%', '#565E68'],
      ['50%', '#495059'],
      ['60%', '#3E454D'],
      ['75%', '#343A41'],
      ['100%', '#2D333A']
    ],
    topBarStops: [
      ['0%', '#99A2AA'],
      ['50%', '#A7B0B8'],
      ['100%', '#99A2AA']
    ],
    innerLipColor: '#565F69',
    strutColorTop: '#8B949E',
    strutColorBot: '#464E57',
    pocketBg: '#121E23',
    canvasCore: '#0F181E',
    canvasEdge: '#050A0E',
    geoColor: '#6D7B88',
    iconOuterTop: '#4E5863',
    iconOuterBot: '#2D343C',
    iconMidStops: [
      ['0%', '#D3DCE5'],
      ['26%', '#98A4B0'],
      ['52%', '#5E6874'],
      ['76%', '#BAC5D0'],
      ['100%', '#687380']
    ],
    iconShadow: '#3D4650',
    iconSpec: '#EEF4FA',
    accent: '#94A3B8',
    accentHi: '#E2E8F0',
    valGrad: 'linear-gradient(180deg,#F8FAFC 0%,#CBD5E1 60%,#94A3B8 100%)',
    glow: 'rgba(148,163,184,0.36)',
    auraCore: 'rgba(148,163,184,0.22)',
    railGrad: 'linear-gradient(90deg,#4E5B69,#94A3B8,#E2E8F0)',
    pillBg: 'rgba(148,163,184,0.14)',
    pillBorder: 'rgba(203,213,225,0.42)',
    pillColor: '#E2E8F0'
  }),
  2: Object.freeze({
    key: 'epic',
    roman: 'II',
    cn: '白银',
    shortCn: '白银',
    en: 'SILVER',
    vStops: [
      ['0%', '#ECECEC'],
      ['10%', '#D0D0D0'],
      ['20%', '#B7B8B7'],
      ['30%', '#AAA8AA'],
      ['40%', '#868686'],
      ['50%', '#706F70'],
      ['60%', '#5D5D5D'],
      ['70%', '#4F4F4F'],
      ['80%', '#444544'],
      ['90%', '#414141'],
      ['100%', '#3E3E3E']
    ],
    topBarStops: [
      ['0%', '#E9E9E9'],
      ['50%', '#ECEDEC'],
      ['100%', '#E9E9E9']
    ],
    innerLipColor: '#7F7F7F',
    strutColorTop: '#C5C6C5',
    strutColorBot: '#535454',
    pocketBg: '#182C31',
    canvasCore: '#0F1E24',
    canvasEdge: '#050B0E',
    geoColor: '#98ACB8',
    iconOuterTop: '#536875',
    iconOuterBot: '#31404A',
    iconMidStops: [
      ['0%', '#FFFFFF'],
      ['24%', '#D1DFE8'],
      ['50%', '#7F96A6'],
      ['74%', '#ECF5F9'],
      ['100%', '#90A7B7']
    ],
    iconShadow: '#556B7A',
    iconSpec: '#FFFFFF',
    accent: '#CBD5E1',
    accentHi: '#F8FAFC',
    valGrad: 'linear-gradient(180deg,#FFFFFF 0%,#E2EBF2 58%,#9BB0C2 100%)',
    glow: 'rgba(203,213,225,0.46)',
    auraCore: 'rgba(203,213,225,0.24)',
    railGrad: 'linear-gradient(90deg,#7A8D9E,#CBD5E1,#FFFFFF)',
    pillBg: 'rgba(226,232,240,0.14)',
    pillBorder: 'rgba(241,245,249,0.48)',
    pillColor: '#F8FAFC'
  }),
  3: Object.freeze({
    key: 'legendary',
    roman: 'III',
    cn: '黄金',
    shortCn: '黄金',
    en: 'GOLD',
    vStops: [
      ['0%', '#F7EDD0'],
      ['10%', '#E4CEA7'],
      ['20%', '#D1B184'],
      ['30%', '#BD9A73'],
      ['40%', '#916E4F'],
      ['50%', '#765741'],
      ['60%', '#634936'],
      ['70%', '#5A4031'],
      ['80%', '#523829'],
      ['90%', '#52392B'],
      ['100%', '#4E3628']
    ],
    topBarStops: [
      ['0%', '#F4EBCB'],
      ['50%', '#F7EDD0'],
      ['100%', '#F4E9C8']
    ],
    innerLipColor: '#8C674C',
    strutColorTop: '#C9A477',
    strutColorBot: '#6B4C37',
    pocketBg: '#182C31',
    canvasCore: '#121D21',
    canvasEdge: '#050A0D',
    geoColor: '#C9A477',
    iconOuterTop: '#6A634F',
    iconOuterBot: '#403B2F',
    iconMidStops: [
      ['0%', '#FFF8DF'],
      ['22%', '#E9C994'],
      ['48%', '#97744B'],
      ['72%', '#FAE4BC'],
      ['100%', '#A27D52']
    ],
    iconShadow: '#6F5232',
    iconSpec: '#FFFCEB',
    accent: '#DFBA82',
    accentHi: '#F7EDD0',
    valGrad: 'linear-gradient(180deg,#FFFDF2 0%,#F7E4B4 56%,#C4965D 100%)',
    glow: 'rgba(218,178,118,0.56)',
    auraCore: 'rgba(218,178,118,0.25)',
    railGrad: 'linear-gradient(90deg,#916E4F,#D9B684,#F7EDD0)',
    pillBg: 'rgba(218,178,118,0.16)',
    pillBorder: 'rgba(247,237,208,0.50)',
    pillColor: '#F7EDD0'
  }),
  4: Object.freeze({
    key: 'mythic',
    roman: 'IV',
    cn: '海克斯晶蓝',
    shortCn: '晶蓝',
    en: 'HEXTECH',
    vStops: [
      ['0%', '#D8FBFF'],
      ['10%', '#A6ECF2'],
      ['20%', '#6FD8E5'],
      ['30%', '#42BDD4'],
      ['40%', '#2894B8'],
      ['50%', '#1E769C'],
      ['60%', '#195E84'],
      ['70%', '#164E70'],
      ['80%', '#134260'],
      ['90%', '#113A55'],
      ['100%', '#0F344C']
    ],
    topBarStops: [
      ['0%', '#C8F6FB'],
      ['50%', '#E2FDFF'],
      ['100%', '#C8F6FB']
    ],
    innerLipColor: '#3BAAC4',
    strutColorTop: '#7DE4EE',
    strutColorBot: '#1B5E7D',
    pocketBg: '#0C2533',
    canvasCore: '#0C2331',
    canvasEdge: '#040B12',
    geoColor: '#3ED4E6',
    iconOuterTop: '#31627C',
    iconOuterBot: '#1B384A',
    iconMidStops: [
      ['0%', '#F0FFFF'],
      ['24%', '#7BF0F6'],
      ['48%', '#1B8CB8'],
      ['74%', '#C2FAFD'],
      ['100%', '#186E99']
    ],
    iconShadow: '#0F4D70',
    iconSpec: '#FFFFFF',
    accent: '#34D5E8',
    accentHi: '#C4FBFF',
    valGrad: 'linear-gradient(180deg,#FFFFFF 0%,#9EF7FC 54%,#2AB9DA 100%)',
    glow: 'rgba(52,213,232,0.64)',
    auraCore: 'rgba(10,200,185,0.30)',
    railGrad: 'linear-gradient(90deg,#1E769C,#34D5E8,#D8FBFF)',
    pillBg: 'rgba(52,213,232,0.16)',
    pillBorder: 'rgba(196,251,255,0.56)',
    pillColor: '#C4FBFF'
  }),
  5: Object.freeze({
    key: 'ultimate',
    roman: 'V',
    cn: '棱彩',
    shortCn: '棱彩',
    en: 'PRISMATIC',
    vStops: [
      ['0%', '#DBC5F7'],
      ['10%', '#ECDCD0'],
      ['20%', '#D3E1BD'],
      ['30%', '#99B8C0'],
      ['40%', '#8397D3'],
      ['50%', '#7978D3'],
      ['60%', '#7E5FDE'],
      ['70%', '#8966D9'],
      ['80%', '#976ED3'],
      ['90%', '#9F72CB'],
      ['100%', '#9B6EC9']
    ],
    topBarStops: [
      ['0%', '#DBC5F7'],
      ['20%', '#C3C2EC'],
      ['35%', '#BDC7E4'],
      ['50%', '#D0D4E4'],
      ['65%', '#BDC8E4'],
      ['80%', '#C2C2EC'],
      ['100%', '#DCC5F7']
    ],
    innerLipColor: '#73688F',
    strutColorTop: '#D3E1BD',
    strutColorBot: '#7B67B2',
    pocketBg: '#523C7B',
    canvasCore: '#17132B',
    canvasEdge: '#060711',
    geoColor: '#BFA4F2',
    iconOuterTop: '#6B6082',
    iconOuterBot: '#3E3652',
    iconMidStops: [
      ['0%', '#FFF8FF'],
      ['22%', '#A2F5FF'],
      ['46%', '#EC9EFF'],
      ['68%', '#8D73FF'],
      ['86%', '#FFD55C'],
      ['100%', '#F5B8FF']
    ],
    iconShadow: '#543C8A',
    iconSpec: '#FFFFFF',
    accent: '#B589F5',
    accentHi: '#EEDBFF',
    valGrad: 'linear-gradient(100deg,#FFFFFF 0%,#D4F7FF 38%,#F8D4FF 70%,#FFEFA8 100%)',
    glow: 'rgba(159,114,203,0.72)',
    auraCore: 'rgba(159,114,203,0.34)',
    railGrad: 'linear-gradient(90deg,#8966D9,#8397D3,#D3E1BD,#DBC5F7)',
    pillBg: 'linear-gradient(120deg,rgba(151,110,211,0.24),rgba(153,184,192,0.22))',
    pillBorder: 'rgba(219,197,247,0.65)',
    pillColor: '#F5ECFF'
  })
});

const HAIDOU_TIER_BY_KEY = Object.freeze({
  locked: 1,
  rare: 1,
  epic: 2,
  legendary: 3,
  mythic: 4,
  ultimate: 5
});

const BASE_HAIDOU_ICONS = Object.freeze({
  single_run_epic: Object.freeze({
    outer:
      '<path d="M15 98 L28 20 L25 58 L19 48 L10 82 Z"/><path d="M113 22 L100 100 L103 62 L109 72 L118 38 Z"/><path d="M35 15 L88 8 L60 25 L66 18 Z"/><path d="M93 113 L40 120 L68 103 L62 110 Z"/><polygon points="94,25 106,20 100,34"/><polygon points="34,103 22,108 28,94"/><path d="M40 36 A34 34 0 0 0 38 78 L44 73 A26 26 0 0 1 46 41 Z" opacity="0.72"/><path d="M88 36 A34 34 0 0 1 90 78 L84 73 A26 26 0 0 0 82 41 Z" opacity="0.72"/>',
    body: '<path d="M64 13 L75 29 L72 75 L64 85 L56 75 L53 29 Z"/><path d="M29 73 L46 66 L64 71 L82 66 L99 73 L88 84 L74 80 L64 85 L54 80 L40 84 Z"/><rect x="59.5" y="83" width="9" height="16" rx="1.5"/><polygon points="64,97 73,106 64,115 55,106"/><polygon points="40,46 48,50 40,54 32,50"/><polygon points="88,46 96,50 88,54 80,50"/>',
    shade:
      '<path d="M64 13 L75 29 L72 75 L64 85 Z"/><path d="M64 71 L82 66 L99 73 L88 84 L74 80 L64 85 Z"/><polygon points="64,97 73,106 64,115"/>',
    spec: '<path d="M64 16 L61.5 32 L64 70 L66.5 32 Z"/><polygon points="64,70 69,76 64,82 59,76"/><polygon points="64,101 68,106 64,111 60,106"/>'
  }),
  titan_tokens: Object.freeze({
    outer:
      '<path d="M64 9 A55 55 0 0 0 21 98 L33 90 A40 40 0 0 1 64 24 V33 L86 18 L64 4 Z"/><path d="M101 27 L91 37 A40 40 0 0 1 104 64 L119 64 A55 55 0 0 0 101 27 Z"/><rect x="103" y="70" width="14" height="6.5" rx="1" transform="rotate(14 110 73)"/><rect x="97" y="83" width="14" height="6.5" rx="1" transform="rotate(30 104 86)"/><rect x="86" y="95" width="14" height="6.5" rx="1" transform="rotate(48 93 98)"/><rect x="72" y="103" width="14" height="6.5" rx="1" transform="rotate(66 79 106)"/><polygon points="34,26 42,20 39,30"/>',
    body: '<polygon points="64,27 94,44 64,61 34,44"/><polygon points="31,49 61,66 61,101 31,84"/><polygon points="97,49 67,66 67,101 97,84"/>',
    shade:
      '<polygon points="97,49 67,66 67,101 97,84"/><polygon points="37,57 55,67 55,91 37,81" opacity="0.55"/>',
    spec: '<polygon points="64,33 84,44 64,55 44,44"/><polygon points="64,56 72,64 64,72 56,64"/><path d="M35 51 L59 65 M64 28 L92 44" stroke="#FFFFFF" stroke-width="1.6" fill="none" opacity="0.7"/>'
  }),
  forge_calls: Object.freeze({
    outer:
      '<path d="M16 48 A50 50 0 0 1 56 12 L52 26 A36 36 0 0 0 29 52 Z"/><path d="M112 48 A50 50 0 0 0 72 12 L76 26 A36 36 0 0 1 99 52 Z"/><polygon points="12,78 27,68 23,86"/><polygon points="116,78 101,68 105,86"/><path d="M20 105 H108 L100 115 H28 Z"/><polygon points="64,7 69,17 59,17"/>',
    body: '<path d="M20 75 H104 L95 86 H83 L92 100 H36 L45 86 H33 L16 79 Z"/><polygon points="36,36 62,26 73,54 47,64"/><polygon points="61,35 96,17 102,27 67,46"/><polygon points="94,14 105,24 101,29 91,19"/><polygon points="35,61 45,69 31,70"/><polygon points="75,60 87,64 77,70"/><polygon points="64,61 69,68 64,73 59,68"/>',
    shade:
      '<path d="M45 86 H83 L92 100 H36 Z"/><polygon points="47,64 73,54 68,42 42,52"/><polygon points="64,41 100,22 102,27 67,46"/>',
    spec: '<polygon points="39,37 60,29 64,37 43,45"/><rect x="26" y="77" width="72" height="3" rx="1"/><polygon points="64,63 67.5,68 64,71.5 60.5,68"/>'
  }),
  grand_convocation: Object.freeze({
    outer:
      '<path d="M18 92 A50 50 0 1 1 110 92 L99 83 A37 37 0 1 0 29 83 Z"/><polygon points="64,5 73,17 64,24 55,17"/><path d="M18 103 H110 L104 113 H24 Z"/><polygon points="16,58 24,52 24,64"/><polygon points="112,58 104,52 104,64"/>',
    body: '<path d="M31 56 A33 30 0 0 1 97 56 Z"/><polygon points="26,59 102,59 98,67 30,67"/><rect x="33" y="70" width="11" height="27" rx="1"/><rect x="51" y="70" width="11" height="27" rx="1"/><rect x="66" y="70" width="11" height="27" rx="1"/><rect x="84" y="70" width="11" height="27" rx="1"/><polygon points="64,17 70,27 64,33 58,27"/>',
    shade:
      '<path d="M64 26 A33 30 0 0 1 97 56 H64 Z"/><rect x="39" y="70" width="5" height="27"/><rect x="57" y="70" width="5" height="27"/><rect x="72" y="70" width="5" height="27"/><rect x="90" y="70" width="5" height="27"/>',
    spec: '<path d="M64 28 C54 34 49 44 48 56 M64 28 C74 34 79 44 80 56" stroke="#FFFFFF" stroke-width="2" fill="none" opacity="0.65"/><rect x="31" y="60.5" width="66" height="2.4" rx="1"/>'
  }),
  deep_marathon: Object.freeze({
    outer:
      '<path fill-rule="evenodd" d="M64 8 L108 26 L120 64 L108 102 L64 120 L20 102 L8 64 L20 26 Z M64 22 L30 36 L22 64 L30 92 L64 106 L98 92 L106 64 L98 36 Z"/><rect x="58" y="8" width="12" height="14" fill="#071117"/><rect x="58" y="106" width="12" height="14" fill="#071117"/><rect x="8" y="58" width="14" height="12" fill="#071117"/><rect x="106" y="58" width="14" height="12" fill="#071117"/><polygon points="64,12 70,18 64,24 58,18"/><polygon points="64,104 70,110 64,116 58,110"/>',
    body: '<polygon points="35,26 93,26 89,35 39,35"/><polygon points="39,93 89,93 93,102 35,102"/><rect x="39" y="36" width="4.5" height="56"/><rect x="84.5" y="36" width="4.5" height="56"/><path d="M46 37 H82 L68 61 H60 Z"/><path fill-rule="evenodd" d="M60 67 H68 L82 91 H46 Z M64 72 L55 85 H73 Z"/>',
    shade: '<path d="M64 37 H82 L68 61 H64 Z"/><path d="M64 67 H68 L82 91 H64 Z"/>',
    spec: '<rect x="62.5" y="58" width="3" height="22" rx="1"/><polygon points="64,77 71,87 57,87"/><rect x="40" y="28" width="48" height="2.6" rx="1"/>'
  }),
  cache_alchemist: Object.freeze({
    outer:
      '<path d="M64 11 A53 53 0 1 0 113 84 L100 78 A39 39 0 1 1 64 25 V35 L89 19 L64 3 Z"/><rect x="100" y="40" width="15" height="6.5" rx="1" transform="rotate(-14 107 43)"/><rect x="103" y="54" width="15" height="6.5" rx="1" transform="rotate(4 110 57)"/><rect x="99" y="68" width="15" height="6.5" rx="1" transform="rotate(20 106 71)"/>',
    body: '<polygon points="50,27 78,27 75,35 53,35"/><rect x="53" y="38" width="22" height="5" rx="1"/><path fill-rule="evenodd" d="M55 45 H73 V53 L93 85 C96 92 92 99 84 99 H44 C36 99 32 92 35 85 L55 53 Z M64 58 L50 75 L64 91 L78 75 Z"/><polygon points="64,63 73,75 64,87 55,75"/>',
    shade:
      '<path d="M64 45 H73 V53 L93 85 C96 92 92 99 84 99 H64 Z" opacity="0.5"/><polygon points="64,63 73,75 64,87"/>',
    spec: '<path d="M53 56 L40 84" stroke="#FFFFFF" stroke-width="2.6" stroke-linecap="round" opacity="0.72"/><polygon points="64,68 69,75 64,82 59,75"/><circle cx="59" cy="49" r="2.2"/>'
  }),
  swarm_commander: Object.freeze({
    outer:
      '<path d="M10 48 L36 14 L47 23 L26 52 L38 84 L25 92 Z"/><path d="M118 48 L92 14 L81 23 L102 52 L90 84 L103 92 Z"/><polygon points="42,106 64,119 86,106 77,97 64,105 51,97"/><polygon points="56,12 64,6 72,12 64,16"/>',
    body: '<polygon points="64,19 83,30 83,52 64,63 45,52 45,30"/><polygon points="41,63 60,74 60,96 41,107 22,96 22,74"/><polygon points="87,63 106,74 106,96 87,107 68,96 68,74"/><polygon points="64,58 72,70 56,70"/>',
    shade:
      '<polygon points="64,19 83,30 83,52 64,63"/><polygon points="41,63 60,74 60,96 41,107"/><polygon points="87,63 106,74 106,96 87,107"/>',
    spec: '<polygon points="64,30 73,35.5 73,46.5 64,52 55,46.5 55,35.5"/><polygon points="41,76 48,80 48,89 41,93 34,89 34,80"/><polygon points="87,76 94,80 94,89 87,93 80,89 80,80"/>'
  }),
  midnight_sentinel: Object.freeze({
    outer:
      '<path d="M80 13 C39 9 9 39 13 79 C17 107 46 123 78 117 C94 113 106 102 114 89 C98 97 86 96 75 92 C48 98 28 80 30 56 C32 35 53 23 80 13 Z"/><polygon points="105,65 119,73 101,80"/><polygon points="96,86 112,92 98,98"/>',
    body: '<path d="M77 88 A33 33 0 1 1 55 27 A25 25 0 0 0 77 88 Z"/><polygon points="86,21 91,38 108,43 91,48 86,65 81,48 64,43 81,38"/><polygon points="75,32 82,39 75,41"/><polygon points="97,32 90,39 97,41"/>',
    shade:
      '<path d="M40 85 A33 33 0 0 0 77 88 A25 25 0 0 1 46 74 Z"/><polygon points="86,43 108,43 91,48 86,65"/>',
    spec: '<path d="M51 31 A29 29 0 0 0 34 72" stroke="#FFFFFF" stroke-width="2.4" stroke-linecap="round" fill="none" opacity="0.72"/><polygon points="86,32 89,40 97,43 89,46 86,54 83,46 75,43 83,40"/>'
  }),
  unbroken_flame: Object.freeze({
    outer:
      '<path d="M16 86 L23 34 L32 60 L23 98 Z"/><path d="M112 86 L105 34 L96 60 L105 98 Z"/><path d="M32 104 Q64 122 96 104 L88 95 Q64 108 40 95 Z"/><polygon points="34,20 46,32 30,36"/><polygon points="94,20 82,32 98,36"/><polygon points="18,62 24,54 26,68"/><polygon points="110,62 104,54 102,68"/>',
    body: '<path fill-rule="evenodd" d="M64 12 C79 30 95 45 95 69 C95 88 82 101 64 101 C46 101 33 88 33 69 C33 54 40 43 50 32 C49 43 54 49 60 49 C57 37 59 24 64 12 Z M64 54 C55 65 52 74 54 83 C56 90 60 93 64 93 C68 93 72 90 74 83 C76 74 73 65 64 54 Z"/><path d="M64 65 C69 72 70 80 64 88 C58 80 59 72 64 65 Z"/><polygon points="44,102 84,102 78,109 50,109"/>',
    shade:
      '<path d="M64 12 C79 30 95 45 95 69 C95 88 82 101 64 101 V93 C68 93 72 90 74 83 C76 74 73 65 64 54 Z" opacity="0.5"/>',
    spec: '<path d="M64 68 C67 73 67.5 79 64 84 C60.5 79 61 73 64 68 Z"/><path d="M63 18 C59 29 59 38 61 46" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round" fill="none" opacity="0.72"/>'
  }),
  model_navigator: Object.freeze({
    outer:
      '<path fill-rule="evenodd" d="M64 7 L113 31 L113 97 L64 121 L15 97 L15 31 Z M64 23 L29 40 L29 88 L64 105 L99 88 L99 40 Z"/><circle cx="64" cy="15" r="3.6" fill="#060C12"/><circle cx="64" cy="113" r="3.6" fill="#060C12"/><circle cx="23" cy="39" r="3.6" fill="#060C12"/><circle cx="105" cy="39" r="3.6" fill="#060C12"/><circle cx="23" cy="89" r="3.6" fill="#060C12"/><circle cx="105" cy="89" r="3.6" fill="#060C12"/>',
    body: '<polygon points="64,23 73,53 105,64 73,75 64,105 55,75 23,64 55,53"/><polygon points="41,41 59,55 55,59"/><polygon points="87,41 73,59 69,55"/><polygon points="87,87 69,73 73,69"/><polygon points="41,87 55,69 59,73"/>',
    shade:
      '<polygon points="64,23 73,53 64,64"/><polygon points="105,64 73,75 64,64"/><polygon points="64,105 55,75 64,64"/><polygon points="23,64 55,53 64,64"/>',
    spec: '<circle cx="64" cy="64" r="10" fill="#060C12"/><polygon points="64,56 72,64 64,72 56,64"/>'
  }),
  code_ocean: Object.freeze({
    outer:
      '<path d="M18 28 Q64 4 110 28 L101 38 Q64 19 27 38 Z"/><path d="M18 100 Q64 124 110 100 L101 90 Q64 109 27 90 Z"/><polygon points="12,56 20,64 12,72 8,64"/><polygon points="116,56 120,64 116,72 108,64"/>',
    body: '<polygon points="47,38 18,64 47,90 55,81 36,64 55,47"/><polygon points="81,38 110,64 81,90 73,81 92,64 73,47"/><polygon points="69,33 79,36 59,95 49,92"/>',
    shade:
      '<polygon points="18,64 47,90 55,81 36,64"/><polygon points="110,64 81,90 73,81 92,64"/><polygon points="74,34.5 79,36 59,95 54,93.5"/>',
    spec: '<polygon points="47,41 24,62 30,64 51,45"/><polygon points="81,41 104,62 98,64 77,45"/><polygon points="64,58 69,64 64,70 59,64"/>'
  }),
  dawn_architect: Object.freeze({
    outer:
      '<polygon points="12,86 116,86 108,97 20,97"/><polygon points="24,102 104,102 96,112 32,112"/><path d="M18 68 A48 48 0 0 1 110 68 L100 68 A38 38 0 0 0 28 68 Z" opacity="0.72"/>',
    body: '<path d="M29 81 A35 35 0 0 1 99 81 Z"/><polygon points="64,12 71,39 57,39"/><polygon points="23,31 46,47 37,56"/><polygon points="105,31 82,47 91,56"/><polygon points="42,20 53,40 46,43"/><polygon points="86,20 75,40 82,43"/>',
    shade: '<path d="M64 46 A35 35 0 0 1 99 81 H64 Z"/><polygon points="64,12 71,39 64,39"/>',
    spec: '<path d="M40 81 A24 24 0 0 1 88 81 Z" opacity="0.5"/><rect x="30" y="77" width="68" height="3.2" rx="1"/>'
  }),
  hypersonic_flow: Object.freeze({
    outer:
      '<path d="M10 42 L54 34 L45 46 L16 52 Z"/><path d="M10 68 L48 62 L39 74 L14 78 Z"/><path d="M84 94 L118 86 L110 98 L78 104 Z"/><path d="M84 26 L116 20 L108 32 L80 36 Z"/>',
    body: '<polygon points="77,13 33,67 61,67 48,115 96,55 68,55"/>',
    shade: '<polygon points="77,13 68,55 96,55 48,115 61,67 54,67"/>',
    spec: '<polygon points="72,22 44,62 56,62 72,32"/><polygon points="62,62 76,62 54,100"/>'
  }),
  standard_backbone: Object.freeze({
    outer:
      '<path fill-rule="evenodd" d="M64 11 A53 53 0 1 1 63.9 11 Z M64 25 A39 39 0 1 0 64.1 25 Z"/><polygon points="57,4 71,4 68,24 60,24"/><polygon points="57,124 71,124 68,104 60,104"/><polygon points="4,57 4,71 24,68 24,60"/><polygon points="124,57 124,71 104,68 104,60"/>',
    body: '<polygon points="64,29 94,46.5 94,81.5 64,99 34,81.5 34,46.5"/>',
    shade: '<polygon points="64,29 94,46.5 94,81.5 64,99"/>',
    spec: '<polygon points="64,41 84,52.5 84,75.5 64,87 44,75.5 44,52.5" fill="#060C12"/><polygon points="64,48 77,56 77,72 64,80 51,72 51,56"/>'
  }),
  flagship_dreadnought: Object.freeze({
    outer:
      '<path d="M12 42 L34 15 L44 26 L27 50 V84 L44 104 L32 114 L12 88 Z"/><path d="M116 42 L94 15 L84 26 L101 50 V84 L84 104 L96 114 L116 88 Z"/><polygon points="46,108 82,108 74,118 54,118"/>',
    body: '<polygon points="41,18 55,18 57,62 39,62"/><polygon points="73,18 87,18 89,62 71,62"/><rect x="38" y="23" width="20" height="6" rx="1"/><rect x="70" y="23" width="20" height="6" rx="1"/><polygon points="32,65 96,65 90,103 64,108 38,103"/>',
    shade:
      '<polygon points="48,18 55,18 57,62 48,62"/><polygon points="80,18 87,18 89,62 80,62"/><polygon points="64,65 96,65 90,103 64,108"/>',
    spec: '<polygon points="42,72 86,72 82,82 46,82"/><polygon points="64,84 71,92 64,100 57,92"/>'
  }),
  deep_dialectic: Object.freeze({
    outer:
      '<path d="M18 64 A46 46 0 0 1 94 26 L85 38 A32 32 0 0 0 33 64 Z"/><path d="M110 64 A46 46 0 0 1 34 102 L43 90 A32 32 0 0 0 95 64 Z"/><polygon points="94,20 105,30 92,35"/><polygon points="34,108 23,98 36,93"/>',
    body: '<path fill-rule="evenodd" d="M64 24 C86 24 100 41 100 64 C100 87 86 104 64 104 C42 104 28 87 28 64 C28 41 42 24 64 24 Z M64 38 C51 38 42 49 42 64 C42 79 51 90 64 90 C77 90 86 79 86 64 C86 49 77 38 64 38 Z"/><polygon points="64,43 80,64 64,85 48,64"/>',
    shade:
      '<path d="M64 24 C86 24 100 41 100 64 C100 87 86 104 64 104 V90 C77 90 86 79 86 64 C86 49 77 38 64 38 Z" opacity="0.5"/><polygon points="64,43 80,64 64,85"/>',
    spec: '<polygon points="64,51 72,64 64,77 56,64"/><path d="M36 52 A30 30 0 0 1 56 32" stroke="#FFFFFF" stroke-width="2.2" stroke-linecap="round" fill="none" opacity="0.68"/>'
  })
});

const HAIDOU_ICONS = Object.freeze({
  ...BASE_HAIDOU_ICONS,
  flash_vanguard: BASE_HAIDOU_ICONS.hypersonic_flow
});

function escapeAttr(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

let _seq = 1;
function nextUid(prefix) {
  _seq += 1;
  return `${prefix}_${_seq}`;
}

function resolveHaidouLevel(tierOrLevel) {
  if (typeof tierOrLevel === 'number' && Number.isFinite(tierOrLevel)) {
    return Math.max(1, Math.min(5, Math.round(tierOrLevel)));
  }
  const k = String(tierOrLevel || 'rare');
  return Object.hasOwn(HAIDOU_TIER_BY_KEY, k) ? HAIDOU_TIER_BY_KEY[k] : 1;
}

function resolveBaseIconId(id) {
  const k = id === 'flash_vanguard' ? 'hypersonic_flow' : String(id || 'titan_tokens');
  return Object.hasOwn(BASE_HAIDOU_ICONS, k) ? k : 'titan_tokens';
}

function buildOfficialRiotHaidouFrame(level, hovered, idPrefix) {
  const lv = resolveHaidouLevel(level);
  const t = HAIDOU_TIERS[lv] || HAIDOU_TIERS[3];
  const g = idPrefix ? String(idPrefix) : nextUid(`rf${lv}`);
  const vStops = t.vStops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join('');
  const topStops = t.topBarStops
    .map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`)
    .join('');
  const isPris = lv === 5;
  const isHigh = lv >= 3;
  const outerMoldingPath =
    'M26,0L286,0Q312,0 312,26L312,486Q312,512 286,512L26,512Q0,512 0,486L0,26Q0,0 26,0ZM31,21Q21,21 21,31L21,481Q21,491 31,491L281,491Q291,491 291,481L291,31Q291,21 281,21Z';
  const innerBevelLipPath =
    'M27,14L285,14Q298,14 298,27L298,485Q298,498 285,498L27,498Q14,498 14,485L14,27Q14,14 27,14ZM30,21Q21,21 21,30L21,482Q21,491 30,491L282,491Q291,491 291,482L291,30Q291,21 282,21Z';
  const tlBar = 'M111,20L101,30L63,30L30,63L30,152L20,162';
  const trBar = 'M201,20L211,30L249,30L282,63L282,152L292,162';
  const blBar = 'M111,492L101,482L63,482L30,449L30,360L20,350';
  const brBar = 'M201,492L211,482L249,482L282,449L282,360L292,350';

  return `<svg class="hd-frame-svg" viewBox="0 0 312 512" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><defs><linearGradient id="${g}_v" x1="0" y1="0" x2="0" y2="1">${vStops}</linearGradient><linearGradient id="${g}_top" x1="0" y1="0" x2="1" y2="0">${topStops}</linearGradient><linearGradient id="${g}_tf" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#FFF" stop-opacity="1"/><stop offset="5.5%" stop-color="#FFF" stop-opacity=".95"/><stop offset="11%" stop-color="#FFF" stop-opacity="0"/></linearGradient><mask id="${g}_tm"><rect width="312" height="512" fill="url(#${g}_tf)"/></mask><radialGradient id="${g}_bg" cx="50%" cy="34%" r="72%"><stop offset="0%" stop-color="${t.canvasCore}"/><stop offset="56%" stop-color="#061015"/><stop offset="100%" stop-color="${t.canvasEdge}"/></radialGradient><radialGradient id="${g}_vg" cx="50%" cy="50%" r="68%"><stop offset="68%" stop-color="#000" stop-opacity="0"/><stop offset="100%" stop-color="#000" stop-opacity=".58"/></radialGradient>${hovered ? `<filter id="${g}_gl" x="-12%" y="-12%" width="124%" height="124%"><feDropShadow dx="0" dy="0" stdDeviation="6" flood-color="${t.accentHi}" flood-opacity=".8"/></filter>` : ''}<clipPath id="${g}_ic"><rect x="20" y="20" width="272" height="472" rx="10"/></clipPath></defs><rect x="10" y="10" width="292" height="492" rx="20" fill="url(#${g}_bg)"/><g clip-path="url(#${g}_ic)" opacity="${isPris ? '.13' : isHigh ? '.1' : '.07'}"><circle cx="156" cy="182" r="106" fill="none" stroke="${t.geoColor}" stroke-width="1"/><circle cx="156" cy="182" r="84" fill="none" stroke="${t.geoColor}" stroke-width=".9" stroke-dasharray="4 5"/><line x1="156" y1="38" x2="156" y2="326" stroke="${t.geoColor}" stroke-width=".7"/><line x1="28" y1="182" x2="284" y2="182" stroke="${t.geoColor}" stroke-width=".7"/></g><rect x="20" y="20" width="272" height="472" rx="10" fill="url(#${g}_vg)"/><g clip-path="url(#${g}_ic)"><polygon points="20,20 110,20 101,30 61,30 30,61 30,152 20,161" fill="${t.pocketBg}"/><polygon points="292,20 202,20 211,30 251,30 282,61 282,152 292,161" fill="${t.pocketBg}"/><polygon points="20,492 110,492 101,482 61,482 30,451 30,360 20,351" fill="${t.pocketBg}"/><polygon points="292,492 202,492 211,482 251,482 282,451 282,360 292,351" fill="${t.pocketBg}"/><path d="${tlBar}" fill="none" stroke="#000" stroke-opacity=".62" stroke-width="11" stroke-linejoin="miter"/><path d="${trBar}" fill="none" stroke="#000" stroke-opacity=".62" stroke-width="11" stroke-linejoin="miter"/><path d="${blBar}" fill="none" stroke="#000" stroke-opacity=".62" stroke-width="11" stroke-linejoin="miter"/><path d="${brBar}" fill="none" stroke="#000" stroke-opacity=".62" stroke-width="11" stroke-linejoin="miter"/><path d="${tlBar}" fill="none" stroke="url(#${g}_v)" stroke-width="8.5" stroke-linejoin="miter"/><path d="${trBar}" fill="none" stroke="url(#${g}_v)" stroke-width="8.5" stroke-linejoin="miter"/><path d="${blBar}" fill="none" stroke="url(#${g}_v)" stroke-width="8.5" stroke-linejoin="miter"/><path d="${brBar}" fill="none" stroke="url(#${g}_v)" stroke-width="8.5" stroke-linejoin="miter"/><path d="${tlBar}" fill="none" stroke="#000" stroke-opacity=".32" stroke-width="1.4" transform="translate(-3.5,-3.5)"/><path d="${trBar}" fill="none" stroke="#000" stroke-opacity=".32" stroke-width="1.4" transform="translate(3.5,-3.5)"/><path d="${blBar}" fill="none" stroke="#000" stroke-opacity=".32" stroke-width="1.4" transform="translate(-3.5,3.5)"/><path d="${brBar}" fill="none" stroke="#000" stroke-opacity=".32" stroke-width="1.4" transform="translate(3.5,3.5)"/></g><g${hovered ? ` filter="url(#${g}_gl)"` : ''}><path fill-rule="evenodd" d="${outerMoldingPath}" fill="url(#${g}_v)"/><path fill-rule="evenodd" d="${outerMoldingPath}" fill="url(#${g}_top)" mask="url(#${g}_tm)"/><path fill-rule="evenodd" d="${innerBevelLipPath}" fill="${t.innerLipColor}" opacity=".58"/><rect x="20.5" y="20.5" width="271" height="471" rx="9.5" fill="none" stroke="#000" stroke-opacity=".62" stroke-width="2.6"/><rect x="1.5" y="1.5" width="309" height="509" rx="25" fill="none" stroke="#FFF" stroke-opacity=".24" stroke-width="1.6"/></g></svg>`;
}

function renderMastercraftIconSvg(id, level, idPrefix) {
  const lv = resolveHaidouLevel(level);
  const t = HAIDOU_TIERS[lv] || HAIDOU_TIERS[3];
  const spec = Object.hasOwn(HAIDOU_ICONS, id) ? HAIDOU_ICONS[id] : HAIDOU_ICONS.titan_tokens;
  const g = idPrefix ? String(idPrefix) : nextUid(`mi${lv}`);
  const isPris = lv === 5;
  const linearStops = t.iconMidStops
    .map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`)
    .join('');
  const outerGrad = `<linearGradient id="${g}_og" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${t.iconOuterTop}"/><stop offset="100%" stop-color="${t.iconOuterBot}"/></linearGradient>`;
  const defs = isPris
    ? `<defs>${outerGrad}<linearGradient id="${g}_pb" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#D7F7FF"/><stop offset="28%" stop-color="#F2B2FF"/><stop offset="56%" stop-color="#9A7BFF"/><stop offset="80%" stop-color="#FFE173"/><stop offset="100%" stop-color="#F6B8FF"/></linearGradient><radialGradient id="${g}_c1" cx="26%" cy="30%" r="50%"><stop offset="0%" stop-color="#FFF" stop-opacity=".96"/><stop offset="46%" stop-color="#8DF8FF" stop-opacity=".72"/><stop offset="100%" stop-color="#8DF8FF" stop-opacity="0"/></radialGradient><radialGradient id="${g}_c2" cx="76%" cy="74%" r="48%"><stop offset="0%" stop-color="#FFD44D" stop-opacity=".94"/><stop offset="48%" stop-color="#FF96E8" stop-opacity=".62"/><stop offset="100%" stop-color="#FF96E8" stop-opacity="0"/></radialGradient><radialGradient id="${g}_c3" cx="66%" cy="22%" r="44%"><stop offset="0%" stop-color="#A56BFF" stop-opacity=".82"/><stop offset="100%" stop-color="#A56BFF" stop-opacity="0"/></radialGradient><mask id="${g}_msk"><g fill="#FFF">${spec.body}</g></mask><filter id="${g}_sh" x="-18%" y="-18%" width="136%" height="136%"><feDropShadow dx="0" dy="3" stdDeviation="3.5" flood-color="#9F72CB" flood-opacity=".5"/></filter></defs>`
    : `<defs>${outerGrad}<linearGradient id="${g}_mg" x1="0" y1="0" x2="1" y2="1">${linearStops}</linearGradient><filter id="${g}_sh" x="-16%" y="-16%" width="132%" height="132%"><feDropShadow dx="0" dy="3.5" stdDeviation="2.8" flood-color="#000" flood-opacity=".82"/></filter></defs>`;
  const mainFill = isPris
    ? `<g mask="url(#${g}_msk)" filter="url(#${g}_sh)"><rect width="128" height="128" fill="url(#${g}_pb)"/><rect width="128" height="128" fill="url(#${g}_c3)"/><rect width="128" height="128" fill="url(#${g}_c2)"/><rect width="128" height="128" fill="url(#${g}_c1)"/></g>`
    : `<g fill="url(#${g}_mg)" filter="url(#${g}_sh)">${spec.body}</g>`;
  return `<svg class="hd-icon-svg" viewBox="0 0 128 128" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">${defs}<g fill="url(#${g}_og)">${spec.outer}</g>${mainFill}<g fill="${t.iconShadow}" opacity="${isPris ? '.34' : '.42'}">${spec.shade}</g><g fill="${t.iconSpec}" opacity="${isPris ? '.88' : '.72'}">${spec.spec}</g></svg>`;
}

function buildHaidouBackSigilSvg(level, idPrefix) {
  const lv = resolveHaidouLevel(level);
  const t = HAIDOU_TIERS[lv] || HAIDOU_TIERS[3];
  const g = idPrefix ? String(idPrefix) : nextUid(`bs${lv}`);
  return `<svg class="hd-back-sigil" viewBox="0 0 128 128" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><defs><linearGradient id="${g}_rg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${t.accentHi}"/><stop offset="100%" stop-color="${t.accent}"/></linearGradient></defs><circle cx="64" cy="64" r="46" fill="none" stroke="url(#${g}_rg)" stroke-width="1.2" opacity=".42"/><circle cx="64" cy="64" r="36" fill="none" stroke="${t.geoColor}" stroke-width=".9" stroke-dasharray="3 4" opacity=".56"/><polygon points="64,14 107,39 107,89 64,114 21,89 21,39" fill="none" stroke="url(#${g}_rg)" stroke-width="1.5" opacity=".68"/><polygon points="64,28 94,64 64,100 34,64" fill="none" stroke="${t.accentHi}" stroke-width="1.1" opacity=".48"/><polygon points="64,46 72,58 84,64 72,70 64,82 56,70 44,64 56,58" fill="url(#${g}_rg)" opacity=".88"/><polygon points="64,54 68,61 75,64 68,67 64,74 60,67 53,64 60,61" fill="#FFF" opacity=".9"/></svg>`;
}

function tierVarsStyle(lv) {
  const t = HAIDOU_TIERS[resolveHaidouLevel(lv)] || HAIDOU_TIERS[3];
  return `--hd-accent:${t.accent};--hd-hi:${t.accentHi};--hd-glow:${t.glow};--hd-aura:${t.auraCore};--hd-val-grad:${t.valGrad};--hd-rail:${t.railGrad};--hd-pill-bg:${t.pillBg};--hd-pill-bd:${t.pillBorder};--hd-pill-fg:${t.pillColor};`;
}

function renderHaidouCardFaceHtml(opts = {}) {
  const lv = resolveHaidouLevel(opts.level ?? opts.tierKey);
  const t = HAIDOU_TIERS[lv] || HAIDOU_TIERS[3];
  const pct = Math.max(
    8,
    Math.min(94, Math.round(Number(opts.progressPct ?? (opts.isLocked ? 32 : 88))))
  );
  const pfx = opts.idPrefix ? String(opts.idPrefix) : nextUid(`hf${lv}`);
  const title = escapeAttr(opts.title || '');
  const mainVal = escapeAttr(opts.mainVal || '—');
  const thr = opts.thresholdTxt ? escapeAttr(opts.thresholdTxt) : '';
  const odTxt = escapeAttr(opts.odBadgeTxt || (opts.isLocked ? `${pct}%` : '✓'));
  const odLv = Math.max(0, Number(opts.overdriveLevel || 0));
  const odCls = opts.isLocked
    ? ' is-pending-plain'
    : odLv > 0
      ? ` is-overdrive-${Math.min(3, odLv)}`
      : ' is-reached-plain';
  const compactCls = opts.compact ? ' is-compact' : '';
  const lockedCls = opts.isLocked ? ' is-locked' : '';
  const footLeft = opts.footLeft ? escapeAttr(opts.footLeft) : '';
  const footRight = opts.footRight ? escapeAttr(opts.footRight) : '';
  const footHtml =
    footLeft || footRight
      ? `<div class="hd-ins-foot"><span>${footLeft}</span><span dir="ltr">${footRight}</span></div>`
      : '';
  return `<div class="hd-face hd-tier-${t.key}${compactCls}${lockedCls}" style="${tierVarsStyle(lv)}">${buildOfficialRiotHaidouFrame(lv, false, `${pfx}_f`)}<div class="hd-aura" aria-hidden="true"></div><div class="hd-sheen" aria-hidden="true"></div><div class="hd-burst" aria-hidden="true"></div><div class="hd-content"><div class="hd-top"><span class="ach-cond-pill hd-od-pill${odCls}" dir="ltr">${odTxt}</span><span class="hd-tier-pill" dir="ltr">◆ ${t.roman}</span></div><div class="hd-icon-wrap">${renderMastercraftIconSvg(opts.id, lv, `${pfx}_i`)}</div><div class="hd-divider" aria-hidden="true"><span></span><i></i><span></span></div><p class="hd-title" title="${title}">${title}</p><div class="hd-plinth"><div class="hd-val-row" dir="ltr"><span class="hd-val">${mainVal}</span>${thr ? `<span class="ach-val-thr hd-thr">${thr}</span>` : ''}</div><div class="hd-rail"><span class="hd-rail-fill" style="width:${pct}%"><i class="hd-rail-gem"></i></span></div></div>${footHtml}</div></div>`;
}

function renderHaidouCardBackHtml(opts = {}) {
  const lv = resolveHaidouLevel(opts.level ?? opts.tierKey);
  const t = HAIDOU_TIERS[lv] || HAIDOU_TIERS[3];
  const pfx = opts.idPrefix ? String(opts.idPrefix) : nextUid(`hb${lv}`);
  const archiveTag = escapeAttr(opts.archiveTag || '01');
  const tapHint = escapeAttr(opts.tapHint || '点击翻牌');
  const compactCls = opts.compact ? ' is-compact' : '';
  return `<div class="hd-back hd-tier-${t.key}${compactCls}" style="${tierVarsStyle(lv)}">${buildOfficialRiotHaidouFrame(lv, false, `${pfx}_b`)}<div class="hd-back-glow" aria-hidden="true"></div><div class="hd-back-sheen" aria-hidden="true"></div><div class="hd-back-content"><span class="hd-back-tag">${archiveTag}</span><div class="hd-back-sigil-wrap">${buildHaidouBackSigilSvg(lv, `${pfx}_s`)}</div><span class="hd-back-hint">${tapHint}</span></div></div>`;
}

function buildHaidouInspectorHostHtml(opts = {}) {
  const lv = resolveHaidouLevel(opts.level ?? opts.tierKey);
  const t = HAIDOU_TIERS[lv] || HAIDOU_TIERS[3];
  const pct = Math.max(
    8,
    Math.min(94, Math.round(Number(opts.progressPct ?? (opts.isLocked ? 32 : 88))))
  );
  const initKey = resolveBaseIconId(opts.id);
  const title = escapeAttr(opts.title || '');
  const mainVal = escapeAttr(opts.mainVal || '—');
  const thr = opts.thresholdTxt ? escapeAttr(opts.thresholdTxt) : '';
  const odTxt = escapeAttr(opts.odBadgeTxt || (opts.isLocked ? `${pct}%` : '✓'));
  const lockedCls = opts.isLocked ? ' is-locked' : '';
  const footLeft = opts.footLeft ? escapeAttr(opts.footLeft) : '';
  const footRight = opts.footRight ? escapeAttr(opts.footRight) : '';

  const iconSymbolDefs = Object.entries(BASE_HAIDOU_ICONS)
    .map(
      ([k, sp]) =>
        `<g id="ag-hdi-outer-${k}">${sp.outer}</g><g id="ag-hdi-body-${k}">${sp.body}</g><g id="ag-hdi-shade-${k}">${sp.shade}</g><g id="ag-hdi-spec-${k}">${sp.spec}</g>`
    )
    .join('');

  const tierGradDefs = [1, 2, 3, 4, 5]
    .map((n) => {
      const tn = HAIDOU_TIERS[n];
      const og = `<linearGradient id="ag_ins_og_${n}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${tn.iconOuterTop}"/><stop offset="100%" stop-color="${tn.iconOuterBot}"/></linearGradient>`;
      if (n === 5) return og;
      const stops = tn.iconMidStops
        .map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`)
        .join('');
      return `${og}<linearGradient id="ag_ins_mg_${n}" x1="0" y1="0" x2="1" y2="1">${stops}</linearGradient>`;
    })
    .join('');

  const framesHtml = [1, 2, 3, 4, 5]
    .map(
      (fLv) =>
        `<div class="hd-ins-frame-slot" data-lv="${fLv}"${fLv === lv ? '' : ' hidden'}>${buildOfficialRiotHaidouFrame(fLv, false, `insf${fLv}`)}</div>`
    )
    .join('');

  const isPris = lv === 5;
  const stdGradIdx = isPris ? 4 : lv;

  return `<svg class="hd-ins-defs-svg" width="0" height="0" aria-hidden="true"><defs>${iconSymbolDefs}${tierGradDefs}<filter id="ag_ins_sh_std" x="-16%" y="-16%" width="132%" height="132%"><feDropShadow dx="0" dy="3.5" stdDeviation="2.8" flood-color="#000" flood-opacity=".82"/></filter><linearGradient id="ag_ins_pb_5" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#D7F7FF"/><stop offset="28%" stop-color="#F2B2FF"/><stop offset="56%" stop-color="#9A7BFF"/><stop offset="80%" stop-color="#FFE173"/><stop offset="100%" stop-color="#F6B8FF"/></linearGradient><radialGradient id="ag_ins_c1_5" cx="26%" cy="30%" r="50%"><stop offset="0%" stop-color="#FFF" stop-opacity=".96"/><stop offset="46%" stop-color="#8DF8FF" stop-opacity=".72"/><stop offset="100%" stop-color="#8DF8FF" stop-opacity="0"/></radialGradient><radialGradient id="ag_ins_c2_5" cx="76%" cy="74%" r="48%"><stop offset="0%" stop-color="#FFD44D" stop-opacity=".94"/><stop offset="48%" stop-color="#FF96E8" stop-opacity=".62"/><stop offset="100%" stop-color="#FF96E8" stop-opacity="0"/></radialGradient><radialGradient id="ag_ins_c3_5" cx="66%" cy="22%" r="44%"><stop offset="0%" stop-color="#A56BFF" stop-opacity=".82"/><stop offset="100%" stop-color="#A56BFF" stop-opacity="0"/></radialGradient><mask id="ag_ins_p_msk"><g fill="#FFF"><use class="hd-ins-use-pbody" href="#ag-hdi-body-${initKey}"/></g></mask><filter id="ag_ins_sh_5" x="-18%" y="-18%" width="136%" height="136%"><feDropShadow dx="0" dy="3" stdDeviation="3.5" flood-color="#9F72CB" flood-opacity=".5"/></filter></defs></svg><div class="hd-face hd-ins-face hd-tier-${t.key}${lockedCls}" style="${tierVarsStyle(lv)}">${framesHtml}<div class="hd-aura" aria-hidden="true"></div><div class="hd-sheen" aria-hidden="true"></div><div class="hd-content"><div class="hd-top"><span class="hd-od-pill hd-ins-od" dir="ltr">${odTxt}</span><span class="hd-tier-pill hd-ins-roman" dir="ltr">◆ ${t.roman}</span></div><div class="hd-icon-wrap"><svg class="hd-icon-svg" viewBox="0 0 128 128" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><g class="hd-ins-og" fill="url(#ag_ins_og_${lv})"><use class="hd-ins-use-outer" href="#ag-hdi-outer-${initKey}"/></g><g class="hd-ins-std-body" fill="url(#ag_ins_mg_${stdGradIdx})" filter="url(#ag_ins_sh_std)"${isPris ? ' hidden' : ''}><use class="hd-ins-use-body" href="#ag-hdi-body-${initKey}"/></g><g class="hd-ins-pris-body" mask="url(#ag_ins_p_msk)" filter="url(#ag_ins_sh_5)"${isPris ? '' : ' hidden'}><rect width="128" height="128" fill="url(#ag_ins_pb_5)"/><rect width="128" height="128" fill="url(#ag_ins_c3_5)"/><rect width="128" height="128" fill="url(#ag_ins_c2_5)"/><rect width="128" height="128" fill="url(#ag_ins_c1_5)"/></g><g class="hd-ins-shade" fill="${t.iconShadow}" opacity="${isPris ? '.34' : '.42'}"><use class="hd-ins-use-shade" href="#ag-hdi-shade-${initKey}"/></g><g class="hd-ins-spec" fill="${t.iconSpec}" opacity="${isPris ? '.88' : '.72'}"><use class="hd-ins-use-spec" href="#ag-hdi-spec-${initKey}"/></g></svg></div><div class="hd-divider" aria-hidden="true"><span></span><i></i><span></span></div><p class="hd-title hd-ins-title">${title}</p><div class="hd-plinth"><div class="hd-val-row" dir="ltr"><span class="hd-val hd-ins-val">${mainVal}</span><span class="hd-thr hd-ins-thr"${thr ? '' : ' hidden'}>${thr}</span></div><div class="hd-rail"><span class="hd-rail-fill hd-ins-rail" style="width:${pct}%"><i class="hd-rail-gem"></i></span></div></div><div class="hd-ins-foot"><span class="hd-ins-foot-l">${footLeft}</span><span class="hd-ins-foot-r" dir="ltr">${footRight}</span></div></div></div>`;
}

function buildHaidouClientEngineSnippet() {
  const compactTiers = {};
  for (let lv = 1; lv <= 5; lv += 1) {
    const t = HAIDOU_TIERS[lv];
    compactTiers[lv] = {
      k: t.key,
      r: t.roman,
      sh: t.iconShadow,
      sp: t.iconSpec,
      ac: t.accent,
      hi: t.accentHi,
      vg: t.valGrad,
      gl: t.glow,
      au: t.auraCore,
      rg: t.railGrad,
      pb: t.pillBg,
      pd: t.pillBorder,
      pc: t.pillColor
    };
  }
  const tiersJson = JSON.stringify(compactTiers);
  const validKeys = JSON.stringify(Object.keys(BASE_HAIDOU_ICONS));
  return `var _HD_T=${tiersJson},_HD_K=${validKeys};
function _hdRenderInsCard(host,id,lv,title,val,thr,od,pct,locked,footL,footR){if(!host)return;var n=Math.max(1,Math.min(5,parseInt(lv,10)||3)),t=_HD_T[n]||_HD_T[3],p=Math.max(8,Math.min(94,Math.round(pct||0))),ip=n===5;
var ik=id==='flash_vanguard'?'hypersonic_flow':String(id||'titan_tokens');if(_HD_K.indexOf(ik)===-1)ik='titan_tokens';
var fc=host.querySelector('.hd-ins-face');if(!fc)return;
fc.className='hd-face hd-ins-face hd-tier-'+t.k+(locked?' is-locked':'');
fc.style.setProperty('--hd-accent',t.ac);fc.style.setProperty('--hd-hi',t.hi);fc.style.setProperty('--hd-glow',t.gl);fc.style.setProperty('--hd-aura',t.au);fc.style.setProperty('--hd-val-grad',t.vg);fc.style.setProperty('--hd-rail',t.rg);fc.style.setProperty('--hd-pill-bg',t.pb);fc.style.setProperty('--hd-pill-bd',t.pd);fc.style.setProperty('--hd-pill-fg',t.pc);
Array.prototype.slice.call(fc.querySelectorAll('.hd-ins-frame-slot')).forEach(function(sl){sl.hidden=parseInt(sl.getAttribute('data-lv'),10)!==n;});
var uO=fc.querySelector('.hd-ins-use-outer'),uB=fc.querySelector('.hd-ins-use-body'),uP=host.querySelector('.hd-ins-use-pbody'),uS=fc.querySelector('.hd-ins-use-shade'),uC=fc.querySelector('.hd-ins-use-spec');
if(uO)uO.setAttribute('href','#ag-hdi-outer-'+ik);if(uB)uB.setAttribute('href','#ag-hdi-body-'+ik);if(uP)uP.setAttribute('href','#ag-hdi-body-'+ik);if(uS)uS.setAttribute('href','#ag-hdi-shade-'+ik);if(uC)uC.setAttribute('href','#ag-hdi-spec-'+ik);
var gO=fc.querySelector('.hd-ins-og'),gStd=fc.querySelector('.hd-ins-std-body'),gPris=fc.querySelector('.hd-ins-pris-body'),gSh=fc.querySelector('.hd-ins-shade'),gSp=fc.querySelector('.hd-ins-spec');
if(gO)gO.setAttribute('fill','url(#ag_ins_og_'+n+')');
if(gStd){if(ip)gStd.setAttribute('hidden','');else{gStd.removeAttribute('hidden');gStd.setAttribute('fill','url(#ag_ins_mg_'+n+')');}}
if(gPris){if(ip)gPris.removeAttribute('hidden');else gPris.setAttribute('hidden','');}
if(gSh){gSh.setAttribute('fill',t.sh);gSh.setAttribute('opacity',ip?'.34':'.42');}
if(gSp){gSp.setAttribute('fill',t.sp);gSp.setAttribute('opacity',ip?'.88':'.72');}
var eOd=fc.querySelector('.hd-ins-od'),eRm=fc.querySelector('.hd-ins-roman'),eTt=fc.querySelector('.hd-ins-title'),eVl=fc.querySelector('.hd-ins-val'),eTh=fc.querySelector('.hd-ins-thr'),eRl=fc.querySelector('.hd-ins-rail'),eFl=fc.querySelector('.hd-ins-foot-l'),eFr=fc.querySelector('.hd-ins-foot-r');
if(eOd)eOd.textContent=od||'';if(eRm)eRm.textContent='◆ '+t.r;if(eTt)eTt.textContent=title||'';if(eVl)eVl.textContent=val||'—';
if(eTh){if(thr){eTh.hidden=false;eTh.textContent=thr;}else{eTh.hidden=true;eTh.textContent='';}}
if(eRl)eRl.style.width=p+'%';if(eFl)eFl.textContent=footL||'';if(eFr)eFr.textContent=footR||'';}`;
}

function buildHaidouCss() {
  return `@keyframes hdRevealSweep {
  0% { opacity: 0.92; transform: translateX(-85%); }
  100% { opacity: 0; transform: translateX(92%); }
}
.hd-ins-defs-svg { position: absolute; width: 0; height: 0; overflow: hidden; pointer-events: none; }
.hd-ins-frame-slot { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.hd-ins-frame-slot[hidden] { display: none !important; }
.hd-frame-svg { position: absolute; inset: 0; width: 100%; height: 100%; display: block; pointer-events: none; }
.hd-icon-svg { width: 100%; height: 100%; display: block; pointer-events: none; }
.hd-icon-svg [hidden] { display: none !important; }
.hd-face, .hd-back {
  position: relative;
  width: 100%;
  height: 100%;
  border-radius: 8.33% / 5.08%;
  overflow: hidden;
  background: transparent;
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.54);
  font-family: "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Noto Sans", system-ui, sans-serif;
}
.hd-back {
  box-shadow: 0 12px 26px rgba(0, 0, 0, 0.52), 0 0 16px color-mix(in srgb, var(--hd-glow, rgba(148,163,184,0.34)) 46%, transparent);
}
.hd-face.is-locked .hd-icon-wrap,
.hd-face.is-locked .hd-frame-svg { filter: grayscale(0.92) brightness(0.76); }
.inspector-3d-card.is-locked.is-color-preview .hd-face.is-locked .hd-icon-wrap,
.inspector-3d-card.is-locked.is-color-preview .hd-face.is-locked .hd-frame-svg { filter: none; }
.hd-aura {
  position: absolute;
  left: 10%; right: 10%; top: 14%; bottom: 30%;
  background: radial-gradient(ellipse at center, var(--hd-aura, rgba(218,178,118,0.24)) 0%, transparent 72%);
  pointer-events: none;
  z-index: 1;
}
.hd-sheen, .hd-back-sheen, .hd-burst {
  position: absolute;
  inset: -40% -70%;
  background: linear-gradient(116deg, transparent 41%, rgba(255,255,255,0.20) 48.5%, rgba(255,255,255,0.46) 51%, transparent 59%);
  transform: translateX(-85%);
  opacity: 0;
  pointer-events: none;
  z-index: 5;
  transition: transform 0.72s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.35s ease;
}
.hd-burst {
  background: linear-gradient(114deg, transparent 38%, var(--hd-glow, rgba(218,178,118,0.48)) 47%, rgba(255,255,255,0.68) 50.5%, transparent 61%);
  transition: none;
}
.is-bursting .hd-burst {
  animation: hdRevealSweep 0.68s cubic-bezier(0.22, 1, 0.36, 1) forwards;
}
.hd-back-glow {
  position: absolute;
  inset: 0;
  background: radial-gradient(circle at 50% 48%, var(--hd-aura, rgba(148,163,184,0.24)) 0%, transparent 66%);
  opacity: 0.86;
  pointer-events: none;
  z-index: 1;
}
.hd-content, .hd-back-content {
  position: relative;
  z-index: 3;
  width: 100%;
  height: 100%;
  padding: 15.2% 13.2% 16.2%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  text-align: center;
}
.hd-back-content { padding: 15.8% 13% 16%; }
.hd-top {
  width: 100%;
  padding: 0 4.2%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
}
.hd-od-pill, .hd-tier-pill, .hd-back-tag, .hd-back-hint {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  font-family: "Consolas", "SF Mono", "Segoe UI", ui-monospace, monospace;
  font-weight: 800;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.hd-face .hd-od-pill {
  padding: 2px 7.5px;
  font-size: 10.5px;
  line-height: 1.25;
  background: var(--hd-pill-bg, rgba(218,178,118,0.16));
  border: 1px solid var(--hd-pill-bd, rgba(247,237,208,0.50));
  color: var(--hd-pill-fg, #F7EDD0);
  box-shadow: none;
  text-shadow: none;
}
.hd-face .hd-tier-pill {
  padding: 2px 4px;
  font-size: 10.5px;
  line-height: 1.25;
  background: transparent;
  border: none;
  color: var(--hd-hi, #F7EDD0);
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.9);
}
.hd-icon-wrap {
  position: relative;
  width: 72%;
  aspect-ratio: 1 / 1;
  display: flex;
  align-items: center;
  justify-content: center;
  margin: auto 0;
  filter: drop-shadow(0 6px 14px var(--hd-glow, rgba(0,0,0,0.6)));
}
.hd-divider {
  width: 82%;
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 2px 0 4px;
}
.hd-divider span {
  flex: 1;
  height: 1px;
  background: linear-gradient(90deg, transparent, var(--hd-accent, #DFBA82), transparent);
  opacity: 0.72;
}
.hd-divider i {
  width: 5px;
  height: 5px;
  background: var(--hd-hi, #F7EDD0);
  transform: rotate(45deg);
  box-shadow: 0 0 6px var(--hd-glow, rgba(218,178,118,0.7));
  flex-shrink: 0;
}
.hd-title {
  margin: 0 0 5px;
  max-width: 100%;
  font-size: 14px;
  font-weight: 900;
  letter-spacing: 0.02em;
  line-height: 1.2;
  color: #F8FAFC;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-shadow: 0 1px 6px rgba(0, 0, 0, 0.95);
}
.hd-plinth {
  width: 100%;
  padding: 6.5px 8px 7.5px;
  border-radius: 7px;
  background: rgba(4, 10, 16, 0.80);
  border: 1px solid color-mix(in srgb, var(--hd-accent, #DFBA82) 34%, transparent);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.hd-val-row {
  display: flex;
  align-items: baseline;
  justify-content: center;
  gap: 5px;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
}
.hd-val {
  font-family: "Consolas", "SF Mono", "Segoe UI", ui-monospace, monospace;
  font-size: 14px;
  font-weight: 900;
  line-height: 1.05;
  background: var(--hd-val-grad, linear-gradient(180deg,#FFF,#F7E4B4));
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  font-variant-numeric: tabular-nums;
}
.hd-face .hd-thr {
  font-family: "Consolas", "SF Mono", "Segoe UI", ui-monospace, monospace;
  font-size: 9px;
  font-weight: 700;
  margin: 0;
  color: rgba(203, 213, 225, 0.74);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.hd-face .hd-thr[hidden] { display: none; }
.hd-rail {
  position: relative;
  height: 3.5px;
  width: 100%;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  overflow: visible;
}
.hd-rail-fill {
  position: relative;
  display: block;
  height: 100%;
  max-width: 100%;
  border-radius: 999px;
  background: var(--hd-rail, linear-gradient(90deg,#916E4F,#F7EDD0));
  box-shadow: 0 0 8px var(--hd-glow, rgba(218,178,118,0.65));
}
.hd-rail-gem {
  position: absolute;
  right: -3px;
  top: 50%;
  width: 6px;
  height: 6px;
  background: var(--hd-hi, #FFFFFF);
  transform: translateY(-50%) rotate(45deg);
  box-shadow: 0 0 6px var(--hd-hi, #FFFFFF);
}
.hd-ins-foot {
  width: 100%;
  margin-top: 5px;
  padding: 0 8.5%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  font-weight: 800;
  color: rgba(226, 232, 240, 0.86);
  white-space: nowrap;
}
.hd-face.is-compact .hd-content,
.hd-back.is-compact .hd-back-content { padding: 14.8% 12.4% 15.4%; }
.hd-face.is-compact .hd-top { padding: 0 3.6%; }
.hd-face.is-compact .hd-od-pill { padding: 1.5px 4.5px; font-size: 8px; }
.hd-face.is-compact .hd-tier-pill { padding: 1px 2px; font-size: 8px; }
.hd-face.is-compact .hd-icon-wrap { width: 69%; }
.hd-face.is-compact .hd-divider { margin: 1px 0 2px; gap: 4px; }
.hd-face.is-compact .hd-divider i { width: 4px; height: 4px; }
.hd-face.is-compact .hd-title { font-size: 9.8px; margin: 0 0 2.5px; }
.hd-face.is-compact .hd-plinth { padding: 3.5px 4.5px 4.5px; gap: 2.5px; border-radius: 5px; }
.hd-face.is-compact .hd-val-row { flex-direction: column; align-items: center; gap: 1px; }
.hd-face.is-compact .hd-val { font-size: 10.5px; }
.hd-face.is-compact .hd-thr { font-size: 7px; }
.hd-face.is-compact .hd-rail { height: 2.5px; }
.hd-face.is-compact .hd-rail-gem { width: 4.5px; height: 4.5px; right: -2px; }
.hd-back-tag {
  padding: 2px 7.5px;
  font-size: 8.5px;
  letter-spacing: 0.12em;
  background: rgba(5, 11, 18, 0.72);
  border: 1px solid color-mix(in srgb, var(--hd-accent, #94A3B8) 44%, transparent);
  color: var(--hd-hi, #E2E8F0);
}
.hd-back-sigil-wrap { width: 66%; aspect-ratio: 1 / 1; display: flex; align-items: center; justify-content: center; margin: auto 0; filter: drop-shadow(0 0 12px var(--hd-glow, rgba(148,163,184,0.45))); }
.hd-back-sigil { width: 100%; height: 100%; display: block; }
.hd-back-hint {
  padding: 3px 9px;
  font-size: 9.5px;
  letter-spacing: 0.04em;
  background: rgba(5, 11, 18, 0.80);
  border: 1px solid color-mix(in srgb, var(--hd-accent, #94A3B8) 48%, transparent);
  color: var(--hd-hi, #F8FAFC);
}
.hd-back.is-compact .hd-back-tag { font-size: 6.5px; padding: 1.5px 4.5px; letter-spacing: 0.06em; }
.hd-back.is-compact .hd-back-hint { font-size: 7.2px; padding: 2px 5px; }
#act-prelude .cinema-inner { max-width: 1200px; }
.prelude-grid { grid-template-columns: minmax(290px, 344px) minmax(0, 1fr); gap: 28px; }
.prelude-all-toggle, .prelude-card-toggle { position: absolute; opacity: 0; width: 1px; height: 1px; pointer-events: none; }
.honor-ribbon-actions { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.prelude-all-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3.5px 11px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 800;
  cursor: pointer;
  user-select: none;
  background: linear-gradient(120deg, var(--r-accent), var(--r-accent2));
  color: var(--r-vault-btn-fg);
  border: 1px solid var(--r-accent-strong-55);
  box-shadow: 0 4px 14px var(--r-glow-a);
  transition: transform 0.2s ease, box-shadow 0.2s ease;
}
.prelude-all-btn:hover { transform: translateY(-1px); box-shadow: 0 7px 18px var(--r-glow-b); }
.prelude-all-btn .lbl-reset { display: none; }
.prelude-all-toggle:checked ~ .honor-ribbon-head .prelude-all-btn .lbl-open { display: none; }
.prelude-all-toggle:checked ~ .honor-ribbon-head .prelude-all-btn .lbl-reset { display: inline; }
.honor-emblem-grid.is-haidou-row { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 9px; }
.hd-slot { position: relative; min-width: 0; perspective: 1100px; z-index: 1; transition: z-index 0s linear 0.16s; }
.hd-slot:hover, .hd-slot:has(.is-tilting) { z-index: 30; transition-delay: 0s; }
.hd-card {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 312 / 512;
  border-radius: 8.33% / 5.08%;
  cursor: pointer;
  user-select: none;
  transform-style: preserve-3d;
  --rx: 0deg; --ry: 0deg;
  transform: translateY(0) rotateX(0deg) rotateY(0deg);
  transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1);
}
.hd-flipper {
  position: relative;
  width: 100%;
  height: 100%;
  transform-style: preserve-3d;
  transform: rotateY(0deg);
  transition: transform 0.72s cubic-bezier(0.22, 1, 0.36, 1);
}
.hd-card-back-side, .hd-card-front-side {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border-radius: 8.33% / 5.08%;
  backface-visibility: hidden;
  -webkit-backface-visibility: hidden;
}
.hd-card-front-side { transform: rotateY(180deg); opacity: 0; visibility: hidden; transition: opacity 0.26s ease, visibility 0.26s ease; }
.hd-card-back-side { z-index: 2; transition: opacity 0.26s ease, visibility 0.26s ease; }
.hd-card:hover .hd-back-sheen { opacity: 0.78; transform: translateX(85%); }
.hd-card:hover .hd-flipper { transform: translateY(-3px) rotateX(2deg) rotateY(-4deg); }
.prelude-card-toggle:checked + .hd-card .hd-flipper,
.hd-card.is-static-open .hd-flipper { transform: rotateY(180deg); }
.prelude-card-toggle:checked + .hd-card:hover .hd-flipper { transform: rotateY(180deg); }
.prelude-card-toggle:checked + .hd-card .hd-card-back-side { opacity: 0; visibility: hidden; pointer-events: none; }
.prelude-card-toggle:checked + .hd-card .hd-card-front-side,
.hd-card.is-static-open .hd-card-front-side { opacity: 1; visibility: visible; }
.prelude-card-toggle:checked + .hd-card:hover { transform: translateY(-7px) translateZ(20px); }
.prelude-card-toggle:checked + .hd-card.is-tilting { transition: transform 0.08s linear; transform: translateY(-9px) translateZ(28px) rotateX(var(--rx)) rotateY(var(--ry)); }
.prelude-card-toggle:checked + .hd-card:hover .hd-sheen,
.gacha-toggle:checked + .gacha-card:hover .hd-sheen,
.inspector-3d-card.is-tilting .hd-sheen { opacity: 0.88; transform: translateX(85%); }
.prelude-card-toggle:checked + .hd-card:hover .hd-face,
.gacha-toggle:checked + .gacha-card:hover .hd-face { box-shadow: 0 18px 34px rgba(0,0,0,0.58), 0 0 22px var(--hd-glow, rgba(218,178,118,0.44)); }
.ach-grid .gacha-card { aspect-ratio: 312 / 512; border-radius: 8.33% / 5.08%; }
.ach-grid .gacha-sealed { padding: 0; border-radius: 8.33% / 5.08%; background: transparent !important; background-image: none !important; border: none; filter: none; transform: translateZ(1px); }
.ach-grid .gacha-sealed::after { display: none; }
.ach-grid .gacha-revealed { border-radius: 8.33% / 5.08%; transform: rotateY(180deg) translateZ(1px); }
.ach-grid .gacha-card:hover .hd-back-sheen { opacity: 0.80; transform: translateX(85%); }
.inspector-dialog { width: min(890px, 94vw); }
.inspector-stage { grid-template-columns: 286px minmax(0, 1fr); gap: 26px; }
.inspector-3d-card.is-haidou-ins { width: 276px; height: auto; aspect-ratio: 312 / 512; border-radius: 8.33% / 5.08%; }
.inspector-3d-card.is-haidou-ins .hd-ins-card-host { width: 100%; height: 100%; }
.inspector-3d-card.is-haidou-ins .hd-face { border-radius: 8.33% / 5.08%; box-shadow: 0 24px 54px rgba(0,0,0,0.68), 0 0 34px var(--hd-glow, rgba(218,178,118,0.45)); }
.inspector-3d-card.is-haidou-ins .hd-title { font-size: 18px; }
.inspector-3d-card.is-haidou-ins .hd-val { font-size: 19px; }
.inspector-3d-card.is-haidou-ins .hd-thr { font-size: 10.5px; }
.inspector-3d-card.is-haidou-ins .hd-od-pill { font-size: 11.5px; padding: 3px 9px; }
.inspector-3d-card.is-haidou-ins .hd-tier-pill { font-size: 11.5px; padding: 3px 4px; }
.inspector-title-row { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.inspector-en-code { font-size: 11px; font-weight: 800; letter-spacing: 0.12em; color: var(--r-muted); text-transform: uppercase; }
.inspector-unlock-pill { display: inline-flex; align-items: center; padding: 4px 11px; border-radius: 999px; font-size: 11.5px; font-weight: 800; background: rgba(16, 185, 129, 0.14); border: 1px solid rgba(52, 211, 153, 0.42); color: #6EE7B7; font-variant-numeric: tabular-nums; }
.inspector-unlock-pill[hidden] { display: none; }
.inspector-trajectory-head { margin: 2px 0 -4px; font-size: 11px; font-weight: 800; letter-spacing: 0.05em; color: var(--r-secondary); }
.inspector-tier-switcher.is-trajectory { gap: 7px; }
.inspector-tier-switcher.is-trajectory .inspector-tier-btn {
  padding: 8px 5px 7px;
  border-radius: 11px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
}
.ins-tr-dot {
  width: 17px;
  height: 17px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
  font-weight: 900;
  background: rgba(148, 163, 184, 0.16);
  color: var(--r-muted);
}
.inspector-tier-btn.is-reached .ins-tr-dot {
  background: rgba(52, 211, 153, 0.22);
  color: #6EE7B7;
}
.inspector-tier-btn.is-active .ins-tr-dot {
  background: rgba(255, 255, 255, 0.24);
  color: inherit;
}
.ins-tr-tier { font-size: 11px; font-weight: 900; line-height: 1.15; white-space: nowrap; }
.ins-tr-thr { font-family: "Consolas", "SF Mono", "Segoe UI", ui-monospace, monospace; font-size: 9.5px; font-weight: 700; opacity: 0.78; white-space: nowrap; font-variant-numeric: tabular-nums; }
@media (max-width: 960px) { .honor-emblem-grid.is-haidou-row { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 560px) { .honor-emblem-grid.is-haidou-row { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
html.ag-static-export .prelude-all-btn,
html.ag-static-export .hd-card-back-side,
html.ag-static-export .hd-sheen,
html.ag-static-export .hd-back-sheen,
html.ag-static-export .hd-burst { display: none !important; }
@media print { .prelude-all-btn, .hd-card-back-side, .hd-sheen, .hd-back-sheen, .hd-burst { display: none !important; } }
html.ag-static-export .hd-card,
html.ag-static-export .hd-flipper,
html.ag-static-export .hd-card-front-side {
  transform-style: flat !important;
  perspective: none !important;
  transform: none !important;
  animation: none !important;
  transition: none !important;
}
html.ag-static-export .hd-card-front-side {
  position: relative !important;
  inset: auto !important;
  opacity: 1 !important;
  visibility: visible !important;
  backface-visibility: visible !important;
  -webkit-backface-visibility: visible !important;
}`;
}

module.exports = {
  HAIDOU_TIERS,
  HAIDOU_TIER_BY_KEY,
  HAIDOU_ICONS,
  resolveHaidouLevel,
  buildOfficialRiotHaidouFrame,
  renderMastercraftIconSvg,
  renderHaidouCardFaceHtml,
  renderHaidouCardBackHtml,
  buildHaidouInspectorHostHtml,
  buildHaidouClientEngineSnippet,
  buildHaidouCss
};
