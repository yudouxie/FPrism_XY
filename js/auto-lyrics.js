/**
 * auto-lyrics.js - 无歌词时自动在线搜索并写入歌曲标签
 */

(function () {
  'use strict';

  function T(zh) { return (window.FPrismI18n && window.FPrismI18n.t) ? window.FPrismI18n.t(zh) : zh; }

  var CONFIG = {
    matchThreshold: 60,
    searchLimit: 10,
    requestTimeout: 15000,
    lrclibTimeout: 6000,
    lyricRegion: 'auto',
    saveMode: 'folder',        // 'folder'：存到配置文件夹中的 lyrics 文件夹（默认，不改音频文件）；'embedded'：内嵌到音频标签
    saveTarget: ['embedded'],
    saveTag: 'LYRICS'
  };

  var _profileDirPromise = null;
  function _getProfileDir(invokeFn) {
    if (!_profileDirPromise) {
      _profileDirPromise = Promise.resolve()
        .then(function () { return invokeFn('misc.getProfilePath', {}); })
        .then(function (r) {
          var p = String((r && (r.path || r.value || r.profilePath)) || '').replace(/[\\/]+$/, '');
          if (!p) throw new Error('misc.getProfilePath 未返回路径');
          return p;
        })
        .catch(function (e) { _profileDirPromise = null; throw e; });
    }
    return _profileDirPromise;
  }
  function _writeCfgLyrics(invokeFn, name, content) {
    return _getProfileDir(invokeFn).then(function (prof) {
      var dir = prof + '\\lyrics';
      var target = dir + '\\' + name;
      return invokeFn('file.mkdir', { path: dir }).catch(function () { return null; })
        .then(function () { return invokeFn('file.write', { path: target, content: content }); })
        .then(function (w) {
          if (w && (w.success || w.ok)) return { success: true, path: target };
          return { success: false, error: (w && (w.error || w.message)) || 'file.write 失败' };
        });
    }).catch(function (e) {
      return { success: false, error: (e && e.message) || String(e) };
    });
  }

  function _unwrapTrack(r) {
    if (!r) return null;
    if (r.track !== undefined) return r.track || null;
    return (r.path || r.handle || r.absolutePath || r.title) ? r : null;
  }

  var _lyricCache = new Map();
  var _inFlight = new Map();
  var CACHE_TTL = 60 * 1000;

  function _getCacheKey(track) {
    var key = (track && (track.handle || track.fullPath || track.absolutePath || track.path)) || '';
    key = String(key).trim();
    if (track && !/subsong:/i.test(key)) {
      var sub = track.subsong;
      if (sub == null) {
        var m = /subsong:(\d+)/i.exec(String(track.handle || track.fullPath || track.id || ''));
        if (m) sub = m[1];
      }
      if (sub != null && sub !== '') key += '|sub:' + sub;
    }
    return key;
  }

  var s2tConverter = null;
  var t2sConverter = null;
  var openccState = 0;
  function ensureOpenCC() {
    if (openccState) return;
    openccState = 1;
    var done = function() {
      try {
        if (typeof OpenCC !== 'undefined' && OpenCC.Converter) {
          s2tConverter = OpenCC.Converter({ from: 'cn', to: 'tw' });
          t2sConverter = OpenCC.Converter({ from: 'tw', to: 'cn' });
          _normMemo.clear();
        }
      } catch (e) {
      }
      openccState = 2;
    };
    var kick = function() {
      if (typeof OpenCC !== 'undefined' && OpenCC.Converter) { done(); return; }
      var s = document.createElement('script');
      s.src = 'js/opencc-full.js';
      s.async = true;
      s.onload = done;
      s.onerror = function() {  openccState = 2; };
      (document.head || document.documentElement).appendChild(s);
    };
    if (window.requestIdleCallback) window.requestIdleCallback(kick, { timeout: 5000 });
    else setTimeout(kick, 1200);
  }
  ensureOpenCC();

  var SIMP_CHARS = '啊阿埃挨哎唉哀皑癌蔼矮艾碍爱隘鞍氨安俺按暗岸胺案肮昂盎凹敖熬翱袄傲奥懊澳芭捌扒叭吧笆八疤巴拔跋靶把耙坝霸罢爸白柏百摆佰败拜稗斑班搬扳般颁板版扮拌伴瓣半办绊邦帮梆榜膀绑棒磅蚌镑傍谤苞胞包褒剥薄雹保堡饱宝抱报暴豹鲍爆杯碑悲卑北辈背贝钡倍狈备惫焙被奔苯本笨崩绷甭泵蹦迸逼鼻比鄙笔彼碧蓖蔽毕毙毖币庇痹闭敝弊必辟壁臂避陛鞭边编贬扁便变卞辨辩辫遍标彪膘表鳖憋别瘪彬斌濒滨宾摈兵冰柄丙秉饼炳病并玻菠播拨钵波博勃搏铂箔伯帛舶脖膊渤泊驳捕卜哺补埠不布步簿部怖擦猜裁材才财睬踩采彩菜蔡餐参蚕残惭惨灿苍舱仓沧藏操糙槽曹草厕策侧册测层蹭插叉茬茶查碴搽察岔差诧拆柴豺搀掺蝉馋谗缠铲产阐颤昌猖场尝常长偿肠厂敞畅唱倡超抄钞朝嘲潮巢吵炒车扯撤掣彻澈郴臣辰尘晨忱沉陈趁衬撑称城橙成呈乘程惩澄诚承逞骋秤吃痴持匙池迟弛驰耻齿侈尺赤翅斥炽充冲虫崇宠抽酬畴踌稠愁筹仇绸瞅丑臭初出橱厨躇锄雏滁除楚础储矗搐触处揣川穿椽传船喘串疮窗幢床闯创吹炊捶锤垂春椿醇唇淳纯蠢戳绰疵茨磁雌辞慈瓷词此刺赐次聪葱囱匆从丛凑粗醋簇促蹿篡窜摧崔催脆瘁粹淬翠村存寸磋撮搓措挫错搭达答瘩打大呆歹傣戴带殆代贷袋待逮怠耽担丹单郸掸胆旦氮但惮淡诞弹蛋当挡党荡档刀捣蹈倒岛祷导到稻悼道盗德得的蹬灯登等瞪凳邓堤低滴迪敌笛狄涤翟嫡抵底地蒂第帝弟递缔颠掂滇碘点典靛垫电佃甸店惦奠淀殿碉叼雕凋刁掉吊钓调跌爹碟蝶迭谍叠丁盯叮钉顶鼎锭定订丢东冬董懂动栋侗恫冻洞兜抖斗陡豆逗痘都督毒犊独读堵睹赌杜镀肚度渡妒端短锻段断缎堆兑队对墩吨蹲敦顿囤钝盾遁掇哆多夺垛躲朵跺舵剁惰堕蛾峨鹅俄额讹娥恶厄扼遏鄂饿恩而儿耳尔饵洱二贰发罚筏伐乏阀法珐藩帆番翻樊矾钒繁凡烦反返范贩犯饭泛坊芳方肪房防妨仿访纺放菲非啡飞肥匪诽吠肺废沸费芬酚吩氛分纷坟焚汾粉奋份忿愤粪丰封枫蜂峰锋风疯烽逢冯缝讽奉凤佛否夫敷肤孵扶拂辐幅氟符伏俘服浮涪福袱弗甫抚辅俯釜斧脯腑府腐赴副覆赋复傅付阜父腹负富讣附妇缚咐噶嘎该改概钙盖溉干甘杆柑竿肝赶感秆敢赣冈刚钢缸肛纲岗港杠篙皋高膏羔糕搞镐稿告哥歌搁戈鸽胳疙割革葛格蛤阁隔铬个各给根跟耕更庚羹埂耿梗工攻功恭龚供躬公宫弓巩汞拱贡共钩勾沟苟狗垢构购够辜菇咕箍估沽孤姑鼓古蛊骨谷股故顾固雇刮瓜剐寡挂褂乖拐怪棺关官冠观管馆罐惯灌贯光广逛瑰规圭硅归龟闺轨鬼诡癸桂柜跪贵刽辊滚棍锅郭国果裹过哈骸孩海氦亥害骇酣憨邯韩含涵寒函喊罕翰撼捍旱憾悍焊汗汉夯杭航壕嚎豪毫郝好耗号浩呵喝荷菏核禾和何合盒貉阂河涸赫褐鹤贺嘿黑痕很狠恨哼亨横衡恒轰哄烘虹鸿洪宏弘红喉侯猴吼厚候后呼乎忽瑚壶葫胡蝴狐糊湖弧虎唬护互沪户花哗华猾滑画划化话槐徊怀淮坏欢环桓还缓换患唤痪豢焕涣宦幻荒慌黄磺蝗簧皇凰惶煌晃幌恍谎灰挥辉徽恢蛔回毁悔慧卉惠晦贿秽会烩汇讳诲绘荤昏婚魂浑混豁活伙火获或惑霍货祸击圾基机畸稽积箕肌饥迹激讥鸡姬绩缉吉极棘辑籍集及急疾汲即嫉级挤几脊己蓟技冀季伎祭剂悸济寄寂计记既忌际继纪嘉枷夹佳家加荚颊贾甲钾假稼价架驾嫁歼监坚尖笺间煎兼肩艰奸缄茧检柬碱硷拣捡简俭剪减荐槛鉴践贱见键箭件健舰剑饯渐溅涧建僵姜将浆江疆蒋桨奖讲匠酱降蕉椒礁焦胶交郊浇骄娇嚼搅铰矫侥脚狡角饺缴绞剿教酵轿较叫窖揭接皆秸街阶截劫节茎睛晶鲸京惊精粳经井警景颈静境敬镜径痉靖竟竞净炯窘揪究纠玖韭久灸九酒厩救旧臼舅咎就疚鞠拘狙疽居驹菊局咀矩举沮聚拒据巨具距踞锯俱句惧炬剧捐鹃娟倦眷卷绢撅攫抉掘倔爵桔杰捷睫竭洁结解姐戒藉芥界借介疥诫届巾筋斤金今津襟紧锦仅谨进靳晋禁近烬浸尽劲荆兢觉决诀绝均菌钧军君峻俊竣浚郡骏喀咖卡咯开揩楷凯慨刊堪勘坎砍看康慷糠扛抗亢炕考拷烤靠坷苛柯棵磕颗科壳咳可渴克刻客课肯啃垦恳坑吭空恐孔控抠口扣寇枯哭窟苦酷库裤夸垮挎跨胯块筷侩快宽款匡筐狂框矿眶旷况亏盔岿窥葵奎魁傀馈愧溃坤昆捆困括扩廓阔垃拉喇蜡腊辣啦莱来赖蓝婪栏拦篮阑兰澜谰揽览懒缆烂滥琅榔狼廊郎朗浪捞劳牢老佬姥酪烙涝勒乐雷镭蕾磊累儡垒擂肋类泪棱楞冷厘梨犁黎篱狸离漓理李里鲤礼莉荔吏栗丽厉励砾历利傈例俐痢立粒沥隶力璃哩俩联莲连镰廉怜涟帘敛脸链恋炼练粮凉梁粱良两辆量晾亮谅撩聊僚疗燎寥辽潦了撂镣廖料列裂烈劣猎琳林磷霖临邻鳞淋凛赁吝拎玲菱零龄铃伶羚凌灵陵岭领另令溜琉榴硫馏留刘瘤流柳六龙聋咙笼窿隆垄拢陇楼娄搂篓漏陋芦卢颅庐炉掳卤虏鲁麓碌露路赂鹿潞禄录陆戮驴吕铝侣旅履屡缕虑氯律率滤绿峦挛孪滦卵乱掠略抡轮伦仑沦纶论萝螺罗逻锣箩骡裸落洛骆络妈麻玛码蚂马骂嘛吗埋买麦卖迈脉瞒馒蛮满蔓曼慢漫谩芒茫盲氓忙莽猫茅锚毛矛铆卯茂冒帽貌贸么玫枚梅酶霉煤没眉媒镁每美昧寐妹媚门闷们萌蒙檬盟锰猛梦孟眯醚靡糜迷谜弥米秘觅泌蜜密幂棉眠绵冕免勉娩缅面苗描瞄藐秒渺庙妙蔑灭民抿皿敏悯闽明螟鸣铭名命谬摸摹蘑模膜磨摩魔抹末莫墨默沫漠寞陌谋牟某拇牡亩姆母墓暮幕募慕木目睦牧穆拿哪呐钠那娜纳氖乃奶耐奈南男难囊挠脑恼闹淖呢馁内嫩能妮霓倪泥尼拟你匿腻逆溺蔫拈年碾撵捻念娘酿鸟尿捏聂孽啮镊镍涅您柠狞凝宁拧泞牛扭钮纽脓浓农弄奴努怒女暖虐疟挪懦糯诺哦欧鸥殴藕呕偶沤啪趴爬帕怕琶拍排牌徘湃派攀潘盘磐盼畔判叛乓庞旁耪胖抛咆刨炮袍跑泡呸胚培裴赔陪配佩沛喷盆砰抨烹澎彭蓬棚硼篷膨朋鹏捧碰坯砒霹批披劈琵毗啤脾疲皮匹痞僻屁譬篇偏片骗飘漂瓢票撇瞥拼频贫品聘乒坪苹萍平凭瓶评屏坡泼颇婆破魄迫粕剖扑铺仆莆葡菩蒲埔朴圃普浦谱曝瀑期欺栖戚妻七凄漆柒沏其棋奇歧畦崎脐齐旗祈祁骑起岂乞企启契砌器气迄弃汽泣讫掐洽牵扦钎铅千迁签仟谦乾黔钱钳前潜遣浅谴堑嵌欠歉枪呛腔羌墙蔷强抢橇锹敲悄桥瞧乔侨巧鞘撬翘峭俏窍切茄且怯窃钦侵亲秦琴勤芹擒禽寝沁青轻氢倾卿清擎晴氰情顷请庆琼穷秋丘邱球求囚酋泅趋区蛆曲躯屈驱渠取娶龋趣去圈颧权醛泉全痊拳犬券劝缺炔瘸却鹊榷确雀裙群然燃冉染瓤壤攘嚷让饶扰绕惹热壬仁人忍韧任认刃妊纫扔仍日戎茸蓉荣融熔溶容绒冗揉柔肉茹蠕儒孺如辱乳汝入褥软阮蕊瑞锐闰润若弱撒洒萨腮鳃塞赛三叁伞散桑嗓丧搔骚扫嫂瑟色涩森僧莎砂杀刹沙纱傻啥煞筛晒珊苫杉山删煽衫闪陕擅赡膳善汕扇缮墒伤商赏晌上尚裳梢捎稍烧芍勺韶少哨邵绍奢赊蛇舌舍赦摄射慑涉社设砷申呻伸身深娠绅神沈审婶甚肾慎渗声生甥牲升绳省盛剩胜圣师失狮施湿诗尸虱十石拾时什食蚀实识史矢使屎驶始式示士世柿事拭誓逝势是嗜噬适仕侍释饰氏市恃室视试收手首守寿授售受瘦兽蔬枢梳殊抒输叔舒淑疏书赎孰熟薯暑曙署蜀黍鼠属术述树束戍竖墅庶数漱恕刷耍摔衰甩帅栓拴霜双爽谁水睡税吮瞬顺舜说硕朔烁斯撕嘶思私司丝死肆寺嗣四伺似饲巳松耸怂颂送宋讼诵搜艘擞嗽苏酥俗素速粟僳塑溯宿诉肃酸蒜算虽隋随绥髓碎岁穗遂隧祟孙损笋蓑梭唆缩琐索锁所塌他它她塔獭挞蹋踏胎苔抬台泰酞太态汰坍摊贪瘫滩坛檀痰潭谭谈坦毯袒碳探叹炭汤塘搪堂棠膛唐糖倘躺淌趟烫掏涛滔绦萄桃逃淘陶讨套特藤腾疼誊梯剔踢锑提题蹄啼体替嚏惕涕剃屉天添填田甜恬舔腆挑条迢眺跳贴铁帖厅听烃汀廷停亭庭挺艇通桐酮瞳同铜彤童桶捅筒统痛偷投头透凸秃突图徒途涂屠土吐兔湍团推颓腿蜕褪退吞屯臀拖托脱鸵陀驮驼椭妥拓唾挖哇蛙洼娃瓦袜歪外豌弯湾玩顽丸烷完碗挽晚皖惋宛婉万腕汪王亡枉网往旺望忘妄威巍微危韦违桅围唯惟为潍维苇萎委伟伪尾纬未蔚味畏胃喂魏位渭谓尉慰卫瘟温蚊文闻纹吻稳紊问嗡翁瓮挝蜗涡窝我斡卧握沃巫呜钨乌污诬屋无芜梧吾吴毋武五捂午舞伍侮坞戊雾晤物勿务悟误昔熙析西硒矽晰嘻吸锡牺稀息希悉膝夕惜熄烯溪汐犀檄袭席习媳喜铣洗系隙戏细瞎虾匣霞辖暇峡侠狭下厦夏吓掀锨先仙鲜纤咸贤衔舷闲涎弦嫌显险现献县腺馅羡宪陷限线相厢镶香箱襄湘乡翔祥详想响享项巷橡像向象萧硝霄削哮嚣销消宵淆晓小孝校肖啸笑效楔些歇蝎鞋协挟携邪斜胁谐写械卸蟹懈泄泻谢屑薪芯锌欣辛新忻心信衅星腥猩惺兴刑型形邢行醒幸杏性姓兄凶胸匈汹雄熊休修羞朽嗅锈秀袖绣墟戌需虚嘘须徐许蓄酗叙旭序畜恤絮婿绪续轩喧宣悬旋玄选癣眩绚靴薛学穴雪血勋熏循旬询寻驯巡殉汛训讯逊迅压押鸦鸭呀丫芽牙蚜崖衙涯雅哑亚讶焉咽阉烟淹盐严研蜒岩延言颜阎炎沿奄掩眼衍演艳堰燕厌砚雁唁彦焰宴谚验殃央鸯秧杨扬佯疡羊洋阳氧仰痒养样漾邀腰妖瑶摇尧遥窑谣姚咬舀药要耀椰噎耶爷野冶也页掖业叶曳腋夜液一壹医揖铱依伊衣颐夷遗移仪胰疑沂宜姨彝椅蚁倚已乙矣以艺抑易邑屹亿役臆逸肄疫亦裔意毅忆义益溢诣议谊译异翼翌绎茵荫因殷音阴姻吟银淫寅饮尹引隐印英樱婴鹰应缨莹萤营荧蝇迎赢盈影颖硬映哟拥佣臃痈庸雍踊蛹咏泳涌永恿勇用幽优悠忧尤由邮铀犹油游酉有友右佑釉诱又幼迂淤于盂榆虞愚舆余俞逾鱼愉渝渔隅予娱雨与屿禹宇语羽玉域芋郁吁遇喻峪御愈欲狱育誉浴寓裕预豫驭鸳渊冤元垣袁原援辕园员圆猿源缘远苑愿怨院曰约越跃钥岳粤月悦阅耘云郧匀陨允运蕴酝晕韵孕匝砸杂栽哉灾宰载再在咱攒暂赞赃脏葬遭糟凿藻枣早澡蚤躁噪造皂灶燥责择则泽贼怎增憎曾赠扎喳渣札轧铡闸眨栅榨咋乍炸诈摘斋宅窄债寨瞻毡詹粘沾盏斩辗崭展蘸栈占战站湛绽樟章彰漳张掌涨杖丈帐账仗胀瘴障招昭找沼赵照罩兆肇召遮折哲蛰辙者锗蔗这浙珍斟真甄砧臻贞针侦枕疹诊震振镇阵蒸挣睁征狰争怔整拯正政帧症郑证芝枝支吱蜘知肢脂汁之织职直植殖执值侄址指止趾只旨纸志挚掷至致置帜峙制智秩稚质炙痔滞治窒中盅忠钟衷终种肿重仲众舟周州洲诌粥轴肘帚咒皱宙昼骤珠株蛛朱猪诸诛逐竹烛煮拄瞩嘱主著柱助蛀贮铸筑住注祝驻抓爪拽专砖转撰赚篆桩庄装妆撞壮状椎锥追赘坠缀谆准捉拙卓桌琢茁酌啄着灼浊兹咨资姿滋淄孜紫仔籽滓子自渍字鬃棕踪宗综总纵邹走奏揍租足卒族祖诅阻组钻纂嘴醉最罪尊遵昨左佐柞做作坐座锕嗳嫒瑷暧霭谙铵鹌媪骜鳌钯呗钣鸨龅鹎贲锛荜哔滗铋筚跸苄缏笾骠飑飙镖镳鳔傧缤槟殡膑镔髌鬓禀饽钹鹁钸骖黪恻锸侪钗冁谄谶蒇忏婵骣觇禅镡伥苌怅阊鲳砗伧谌榇碜龀枨柽铖铛饬鸱铳俦帱雠刍绌蹰钏怆缍鹑辍龊鹚苁骢枞辏撺锉鹾哒鞑骀绐殚赕瘅箪谠砀裆焘镫籴诋谛绨觌镝巅钿癫铫鲷鲽铤铥岽鸫窦渎椟牍笃黩簖怼镦炖趸铎谔垩阏轭锇锷鹗颚颛鳄诶迩铒鸸鲕钫鲂绯镄鲱偾沣凫驸绂绋赙麸鲋鳆钆赅尴擀绀戆睾诰缟锆纥镉颍亘赓绠鲠诟缑觏诂毂钴锢鸪鹄鹘鸹掴诖掼鹳鳏犷匦刿妫桧鲑鳜衮绲鲧埚呙帼椁蝈铪阚绗颉灏颢诃阖蛎黉讧荭闳鲎浒鹕骅桦铧奂缳锾鲩鳇诙荟哕浍缋珲晖诨馄阍钬镬讦诘荠叽哜骥玑觊齑矶羁虿跻霁鲚鲫郏浃铗镓蛲谏缣戋戬睑鹣笕鲣鞯绛缰挢峤鹪鲛疖颌鲒卺荩馑缙赆觐刭泾迳弪胫靓阄鸠鹫讵屦榉飓钜锔窭龃锩镌隽谲珏皲剀垲忾恺铠锴龛闶钪铐骒缂轲钶锞颔龈铿喾郐哙脍狯髋诓诳邝圹纩贶匮蒉愦聩篑阃锟鲲蛴崃徕涞濑赉睐铼癞籁岚榄斓镧褴阆锒唠崂铑铹痨鳓诔缧俪郦坜苈莅蓠呖逦骊缡枥栎轹砺锂鹂疠粝跞雳鲡鳢蔹奁潋琏殓裢裣鲢魉缭钌鹩蔺廪檩辚躏绫棂蛏鲮浏骝绺镏鹨茏泷珑栊胧砻偻蒌喽嵝镂瘘耧蝼髅垆撸噜闾泸渌栌橹轳辂辘氇胪鸬鹭舻鲈脔娈栾鸾銮囵荦猡泺椤脶镙榈褛锊呒唛嬷杩劢缦镘颡鳗麽扪焖懑钔芈谧猕祢渑腼黾缈缪闵缗谟蓦馍殁镆钼铙讷铌鲵辇鲶茑袅陧蘖嗫颟蹑苎咛聍侬哝驽钕傩讴怄瓯蹒疱辔纰罴铍谝骈缥嫔钋镤镨蕲骐绮桤碛颀颃鳍佥荨悭骞缱椠钤嫱樯戗炝锖锵镪羟跄诮谯荞缲硗跷惬锲箧锓揿鲭茕蛱巯赇虮鳅诎岖阒觑鸲诠绻辁铨阕阙悫荛娆桡饪轫嵘蝾缛铷颦蚬飒毵糁缫啬铯穑铩鲨酾讪姗骟钐鳝垧殇觞厍滠畲诜谂渖谥埘莳弑轼贳铈鲥绶摅纾闩铄厮驷缌锶鸶薮馊飕锼谡稣谇荪狲唢睃闼铊鳎钛鲐昙钽锬顸傥饧铴镗韬铽缇鹈阗粜龆鲦恸钭钍抟饨箨鼍娲腽纨绾辋诿帏闱沩涠玮韪炜鲔阌莴龌邬庑怃妩骛鹉鹜饩阋玺觋硖苋莶藓岘猃娴鹇痫蚝籼跹芗饷骧缃飨哓潇骁绡枭箫亵撷绁缬陉荥馐鸺诩顼谖铉镟谑泶鳕埙浔鲟垭娅桠氩厣赝俨兖谳恹闫酽魇餍鼹炀轺鹞鳐靥谒邺晔烨诒呓峄饴怿驿缢轶贻钇镒镱瘗舣铟瘾茔莺萦蓥撄嘤滢潆璎鹦瘿颏罂镛莸铕鱿伛俣谀谕蓣嵛饫阈妪纡觎欤钰鹆鹬龉橼鸢鼋钺郓芸恽愠纭韫殒氲瓒趱錾驵赜啧帻箦谮缯谵诏钊谪辄鹧浈缜桢轸赈祯鸩诤峥钲铮筝骘栉栀轵轾贽鸷蛳絷踬踯觯锺纣绉伫槠铢啭馔颞骓缒诼镯谘缁辎赀眦锱龇鲻偬诹驺鲰镞缵躜鳟讠谫郄勐凼坂垅垴埯埝苘荬荮莜莼菰藁揸吒吣咔咝咴噘噼嚯幞岙嵴彷徼犸狍馀馇馓馕愣憷懔丬溆滟溷漤潴澹甯纟绔绱珉枧桊桉槔橥轱轷赍肷胨飚煳煅熘愍淼砜磙眍钚钷铘铞锃锍锎锏锘锝锪锫锿镅镎镢镥镩镲稆鹋鹛鹱疬疴痖癯裥襁耢颥螨麴鲅鲆鲇鲞鲴鲺鲼鳊鳋鳘鳙鞒鞴齄';
  var TRAD_CHARS = '啊阿埃挨哎唉哀皚癌藹矮艾礙愛隘鞍氨安俺按暗岸胺案骯昂盎凹敖熬翺襖傲奧懊澳芭捌扒叭吧笆八疤巴拔跋靶把耙壩霸罷爸白柏百擺佰敗拜稗斑班搬扳般頒板版扮拌伴瓣半辦絆邦幫梆榜膀綁棒磅蚌鎊傍謗苞胞包褒剝薄雹保堡飽寶抱報暴豹鮑爆杯碑悲卑北輩背貝鋇倍狽備憊焙被奔苯本笨崩繃甭泵蹦迸逼鼻比鄙筆彼碧蓖蔽畢斃毖幣庇痹閉敝弊必辟壁臂避陛鞭邊編貶扁便變卞辨辯辮遍標彪膘表鱉憋別癟彬斌瀕濱賓擯兵冰柄丙秉餅炳病並玻菠播撥缽波博勃搏鉑箔伯帛舶脖膊渤泊駁捕蔔哺補埠不布步簿部怖擦猜裁材才財睬踩采彩菜蔡餐參蠶殘慚慘燦蒼艙倉滄藏操糙槽曹草廁策側冊測層蹭插叉茬茶查碴搽察岔差詫拆柴豺攙摻蟬饞讒纏鏟產闡顫昌猖場嘗常長償腸廠敞暢唱倡超抄鈔朝嘲潮巢吵炒車扯撤掣徹澈郴臣辰塵晨忱沈陳趁襯撐稱城橙成呈乘程懲澄誠承逞騁秤吃癡持匙池遲弛馳恥齒侈尺赤翅斥熾充沖蟲崇寵抽酬疇躊稠愁籌仇綢瞅醜臭初出櫥廚躇鋤雛滁除楚礎儲矗搐觸處揣川穿椽傳船喘串瘡窗幢床闖創吹炊捶錘垂春椿醇唇淳純蠢戳綽疵茨磁雌辭慈瓷詞此刺賜次聰蔥囪匆從叢湊粗醋簇促躥篡竄摧崔催脆瘁粹淬翠村存寸磋撮搓措挫錯搭達答瘩打大呆歹傣戴帶殆代貸袋待逮怠耽擔丹單鄲撣膽旦氮但憚淡誕彈蛋當擋黨蕩檔刀搗蹈倒島禱導到稻悼道盜德得的蹬燈登等瞪凳鄧堤低滴迪敵笛狄滌翟嫡抵底地蒂第帝弟遞締顛掂滇碘點典靛墊電佃甸店惦奠澱殿碉叼雕雕刁掉吊釣調跌爹碟蝶叠諜疊丁盯叮釘頂鼎錠定訂丟東冬董懂動棟侗恫凍洞兜抖鬥陡豆逗痘都督毒犢獨讀堵睹賭杜鍍肚度渡妒端短鍛段斷緞堆兌隊對墩噸蹲敦頓囤鈍盾遁掇哆多奪垛躲朵跺舵剁惰墮蛾峨鵝俄額訛娥惡厄扼遏鄂餓恩而兒耳爾餌洱二貳發罰筏伐乏閥法琺藩帆番翻樊礬釩繁凡煩反返範販犯飯泛坊芳方肪房防妨仿訪紡放菲非啡飛肥匪誹吠肺廢沸費芬酚吩氛分紛墳焚汾粉奮份忿憤糞豐封楓蜂峰鋒風瘋烽逢馮縫諷奉鳳佛否夫敷膚孵扶拂輻幅氟符伏俘服浮涪福袱弗甫撫輔俯釜斧脯腑府腐赴副覆賦復傅付阜父腹負富訃附婦縛咐噶嘎該改概鈣蓋溉幹甘桿柑竿肝趕感稈敢贛岡剛鋼缸肛綱崗港杠篙臯高膏羔糕搞鎬稿告哥歌擱戈鴿胳疙割革葛格蛤閣隔鉻個各給根跟耕更庚羹埂耿梗工攻功恭龔供躬公宮弓鞏汞拱貢共鉤勾溝茍狗垢構購夠辜菇咕箍估沽孤姑鼓古蠱骨谷股故顧固雇刮瓜剮寡掛褂乖拐怪棺關官冠觀管館罐慣灌貫光廣逛瑰規圭矽歸龜閨軌鬼詭癸桂櫃跪貴劊輥滾棍鍋郭國果裹過哈骸孩海氦亥害駭酣憨邯韓含涵寒函喊罕翰撼捍旱憾悍焊汗漢夯杭航壕嚎豪毫郝好耗號浩呵喝荷菏核禾和何合盒貉閡河涸赫褐鶴賀嘿黑痕很狠恨哼亨橫衡恒轟哄烘虹鴻洪宏弘紅喉侯猴吼厚候後呼乎忽瑚壺葫胡蝴狐糊湖弧虎唬護互滬戶花嘩華猾滑畫劃化話槐徊懷淮壞歡環桓還緩換患喚瘓豢煥渙宦幻荒慌黃磺蝗簧皇凰惶煌晃幌恍謊灰揮輝徽恢蛔回毀悔慧卉惠晦賄穢會燴匯諱誨繪葷昏婚魂渾混豁活夥火獲或惑霍貨禍擊圾基機畸稽積箕肌饑跡激譏雞姬績緝吉極棘輯籍集及急疾汲即嫉級擠幾脊己薊技冀季伎祭劑悸濟寄寂計記既忌際繼紀嘉枷夾佳家加莢頰賈甲鉀假稼價架駕嫁殲監堅尖箋間煎兼肩艱奸緘繭檢柬堿鹼揀撿簡儉剪減薦檻鑒踐賤見鍵箭件健艦劍餞漸濺澗建僵姜將漿江疆蔣槳獎講匠醬降蕉椒礁焦膠交郊澆驕嬌嚼攪鉸矯僥腳狡角餃繳絞剿教酵轎較叫窖揭接皆稭街階截劫節莖睛晶鯨京驚精粳經井警景頸靜境敬鏡徑痙靖竟競凈炯窘揪究糾玖韭久灸九酒廄救舊臼舅咎就疚鞠拘狙疽居駒菊局咀矩舉沮聚拒據巨具距踞鋸俱句懼炬劇捐鵑娟倦眷卷絹撅攫抉掘倔爵桔傑捷睫竭潔結解姐戒藉芥界借介疥誡屆巾筋斤金今津襟緊錦僅謹進靳晉禁近燼浸盡勁荊兢覺決訣絕均菌鈞軍君峻俊竣浚郡駿喀咖卡咯開揩楷凱慨刊堪勘坎砍看康慷糠扛抗亢炕考拷烤靠坷苛柯棵磕顆科殼咳可渴克刻客課肯啃墾懇坑吭空恐孔控摳口扣寇枯哭窟苦酷庫褲誇垮挎跨胯塊筷儈快寬款匡筐狂框礦眶曠況虧盔巋窺葵奎魁傀饋愧潰坤昆捆困括擴廓闊垃拉喇蠟臘辣啦萊來賴藍婪欄攔籃闌蘭瀾讕攬覽懶纜爛濫瑯榔狼廊郎朗浪撈勞牢老佬姥酪烙澇勒樂雷鐳蕾磊累儡壘擂肋類淚棱楞冷厘梨犁黎籬貍離漓理李裏鯉禮莉荔吏栗麗厲勵礫歷利傈例俐痢立粒瀝隸力璃哩倆聯蓮連鐮廉憐漣簾斂臉鏈戀煉練糧涼梁粱良兩輛量晾亮諒撩聊僚療燎寥遼潦了撂鐐廖料列裂烈劣獵琳林磷霖臨鄰鱗淋凜賃吝拎玲菱零齡鈴伶羚淩靈陵嶺領另令溜琉榴硫餾留劉瘤流柳六龍聾嚨籠窿隆壟攏隴樓婁摟簍漏陋蘆盧顱廬爐擄鹵虜魯麓碌露路賂鹿潞祿錄陸戮驢呂鋁侶旅履屢縷慮氯律率濾綠巒攣孿灤卵亂掠略掄輪倫侖淪綸論蘿螺羅邏鑼籮騾裸落洛駱絡媽麻瑪碼螞馬罵嘛嗎埋買麥賣邁脈瞞饅蠻滿蔓曼慢漫謾芒茫盲氓忙莽貓茅錨毛矛鉚卯茂冒帽貌貿麽玫枚梅酶黴煤沒眉媒鎂每美昧寐妹媚門悶們萌蒙檬盟錳猛夢孟瞇醚靡糜迷謎彌米秘覓泌蜜密冪棉眠綿冕免勉娩緬面苗描瞄藐秒渺廟妙蔑滅民抿皿敏憫閩明螟鳴銘名命謬摸摹蘑模膜磨摩魔抹末莫墨默沫漠寞陌謀牟某拇牡畝姆母墓暮幕募慕木目睦牧穆拿哪吶鈉那娜納氖乃奶耐奈南男難囊撓腦惱鬧淖呢餒內嫩能妮霓倪泥尼擬妳匿膩逆溺蔫拈年碾攆撚念娘釀鳥尿捏聶孽嚙鑷鎳涅您檸獰凝寧擰濘牛扭鈕紐膿濃農弄奴努怒女暖虐瘧挪懦糯諾哦歐鷗毆藕嘔偶漚啪趴爬帕怕琶拍排牌徘湃派攀潘盤磐盼畔判叛乓龐旁耪胖拋咆刨炮袍跑泡呸胚培裴賠陪配佩沛噴盆砰抨烹澎彭蓬棚硼篷膨朋鵬捧碰坯砒霹批披劈琵毗啤脾疲皮匹痞僻屁譬篇偏片騙飄漂瓢票撇瞥拼頻貧品聘乒坪蘋萍平憑瓶評屏坡潑頗婆破魄迫粕剖撲鋪仆莆葡菩蒲埔樸圃普浦譜曝瀑期欺棲戚妻七淒漆柒沏其棋奇歧畦崎臍齊旗祈祁騎起豈乞企啟契砌器氣迄棄汽泣訖掐洽牽扡釬鉛千遷簽仟謙乾黔錢鉗前潛遣淺譴塹嵌欠歉槍嗆腔羌墻薔強搶橇鍬敲悄橋瞧喬僑巧鞘撬翹峭俏竅切茄且怯竊欽侵親秦琴勤芹擒禽寑沁青輕氫傾卿清擎晴氰情頃請慶瓊窮秋丘邱球求囚酋泅趨區蛆曲軀屈驅渠取娶齲趣去圈顴權醛泉全痊拳犬券勸缺炔瘸卻鵲榷確雀裙群然燃冉染瓤壤攘嚷讓饒擾繞惹熱壬仁人忍韌任認刃妊紉扔仍日戎茸蓉榮融熔溶容絨冗揉柔肉茹蠕儒孺如辱乳汝入褥軟阮蕊瑞銳閏潤若弱撒灑薩腮鰓塞賽三三傘散桑嗓喪搔騷掃嫂瑟色澀森僧莎砂殺剎沙紗傻啥煞篩曬珊苫杉山刪煽衫閃陜擅贍膳善汕扇繕墑傷商賞晌上尚裳梢捎稍燒芍勺韶少哨邵紹奢賒蛇舌舍赦攝射懾涉社設砷申呻伸身深娠紳神沈審嬸甚腎慎滲聲生甥牲升繩省盛剩勝聖師失獅施濕詩屍虱十石拾時什食蝕實識史矢使屎駛始式示士世柿事拭誓逝勢是嗜噬適仕侍釋飾氏市恃室視試收手首守壽授售受瘦獸蔬樞梳殊抒輸叔舒淑疏書贖孰熟薯暑曙署蜀黍鼠屬術述樹束戍豎墅庶數漱恕刷耍摔衰甩帥栓拴霜雙爽誰水睡稅吮瞬順舜說碩朔爍斯撕嘶思私司絲死肆寺嗣④伺姒饲巳松聳怂頌送宋訟誦搜艘擞嗽蘇酥俗嫊趚粟僳愬溯蹜訴歗酸祘匴虽陏隨浽髓誶嵗穗嬘隧祟孫損笋蓑逡逡縮鎖鎍鎻葰禢彵咜咜嗒獭挞蹋沓胎苔孡珆溙酞忲忲呔坍摊貪瘫滩墵檀痰憛谭談钽毯袒湠探嘆湠饧溏搪漟橖膛瑭溏倘躺淌趟烫匋濤瑫绦匋洮洮匋匋討套特駦駦庝誊珶剔踢锑諟趧渧渧軆櫕嚏惕珶珶屟兲婖瑱甶甛恬婖睓狣條迢眺朓萜鉄萜廰厛烃汀侹渟渟侹侹艇嗵秱酮瞳哃恫浵僮硧硧茼統痌偸投頭透凸禿湥圖徙蒤凃廜汢汢兎湍團蓷颓蹆蜕蹆蹆昋屯臀柂仛脫袉拕駞袉椭鋖沰唾挖哇蛙哇哇咓襪歪迯豌塆塆琓顽汍烷唍涴梚脕皖惋宛啘萭腕忹迋匄忹蛧暀忹朢莣妄媙蘶嶶佹韦違桅圍惟惟潙潍惟苇崣逶偉沩屗纬沬墛菋嵔媦嵔蘶莅渭媦墛墛衞瘟溫螡妏聞鈫沕穏紊問滃暡瓮挝窩煱窉莪斡臥楃沃莁嗚钨烏汚莁偓嘸蕪梧圄呉毋娬伍圄吘橆⑤侮坞戊霚晤粅匢務圄誤厝凞唽覀硒矽晰嘻扱唶犠浠息唏悉膝汐厝熄烯渓汐犀檄袭席習媳禧铣冼係隙戱細磍虾匣葭轄叚浹浹浹芐厦嗄圷锨锨姺佡鮮汘咸賢銜舷娴涎妶溓显険哯獻縣腺陥羨宪陥限線楿厢镶萫葙襄湘芗翔祥詳想姠啍頙巷潒潒姠潒簘硝霄萷涍嚣销消宵淆哓尒涍校肖啸笑效楔些歇蝎嚡拹挾携峫斜脅喈冩悈啣蟹澥绁瀉塮屑蕲芯锌俽厗噺忻杺信衅暒睲睲瑆興鉶侀形郉垳瑆圉莕悻狌兇兇洶匈汹雄熋咻俢饈朽溴琇莠袖绣歔戌濡歔歔湏俆汻蓄酗溆旮垿畜恤絮胥緒續蓒媗媗悬嫙玆選癣妶絢靴薛敩泬膤洫勛熏揗洵咰浔紃廵咰卂訓卂遜卂壓呷鴉鴨吖吖厊厊蚜崖衙涯蕥啞亞冴漹咽阉煙殗鹽嚴妍蜒啱娫訁顔閻烾沿奄殗眼衍湮滟堰嬿厭砚雁唁彦熖匽谚験殃姎鴦秧昜婸佯疡咩樣陽氧卬癢養樣羕撽崾岆愮愮尧滛窰愮烑吆舀葯婹耀倻噎倻爺嘢冶竾頁掖鄴旪曳腋液液①壹悘揖铱畩吚扆颐夷遗簃儀胰寲沂宜侇彝掎蚁掎巳乁矣姒兿抑昜邑屹億役臆逸肄疫洂裔嬑藙忆義谥溢诣议谊譯異翼翌绎筃荫洇殷堷隂絪荶檭婬夤飮吚吲陻茚渶璎璎鹰應缨瑩萤營荧蝇迊赢盁影颕哽眏喲砽砽臃痈滽澭踊蛹怺怺悀怺恿湧鼡豳沋滺沋尤甴邮铀沋怞遊酉洧伖祐祐釉诱叒孧扜菸纡盂榆虞愚舆悇揄揄渔揄揄渔隅予娯雨玙屿禹荢娪羽砡域芋喐吁喁喻峪御匬慾獄唷謍浴寓裕預豫驭鴛棩寃沅垣媴厡瑗辕圎園園猿羱緣逺夗蒝葾阮曰箹樾跞钥捳粵仴哾閱秐囩郧枃殒狁運藴酝暈韻夃匝咂卆酨酨災宰酨侢茬洎瓒暫瓒賍賍髒蹧蹧凿藻栆皁璪蚤璪璪慥唣灶璪嫧萚荝澤賊怎熷璔嶒熷紥喳碴札轧铡閘喳栅搾咋咋怍怍擿斋宅搾債寨瞻毡詹秥跕盏斬辗崭蹍蘸棧颭戰跕偡綻樟嶂彰漳張礃涨粀扙賬账扙胀瘴障妱昭找沼趙燳罩狣肇佋嗻菥悊蛰辙鍺锗蔗適淅沴斟嫃甄砧臻浈針浈忱疹沴震桭鎮俥篜諍諍姃狰踭姃整拯囸炡帧症鄭姃芷汥伎汥倁倁汥脂汥と枳轵矗淔殖秇惪侄歮栺圵趾呮旨衹梽挚掷臸臸置帜峙淛潪秩雉質炙痔滞菭窒狆盅筗妕衷蔠種妕偅仲衆洀淍詶詶诌粥轴肘帚咒皺宙昼骤咮株咮咮蕏渚诛豩艸烛煑拄瞩瞩炷著炷莇蛀贮铸茿炷炷柷驻抓爪跩抟磚啭撰賺篆桩圧裝妝獞匨匨椎锥搥赘墜綴谆痽浞炪婥棹琢茁酌啄着灼浊兹恣粢恣稵淄孜橴仔籽滓ふ洎渍牸鬃琮琮崈琮縂枞邹趉楱楱蒩娖卒蔟袓蒩蒩蒩鑽纂觜酔朂嶵澊噂葃咗佐柞莋莋唑蓙錒噯嬡璦曖靄諳銨鵪媼驁鰲鈀唄鈑鴇齙鵯賁錛蓽嗶潷鉍篳蹕芐緶籩驃颮飆鏢鑣鰾儐繽檳殯臏鑌髕鬢稟餑鈸鵓鈽驂黲惻鍤儕釵囅諂讖蕆懺嬋驏覘禪鐔倀萇悵閶鯧硨傖諶櫬磣齔棖檉鋮鐺飭鴟銃儔幬讎芻絀躕釧愴綞鶉輟齪鶿蓯驄樅輳攛銼鹺噠韃駘紿殫賧癉簞讜碭襠燾鐙糴詆諦綈覿鏑巔鈿癲銚鯛鰈鋌銩崠鶇竇瀆櫝牘篤黷籪懟鐓燉躉鐸諤堊閼軛鋨鍔鶚顎顓鱷誒邇鉺鴯鮞鈁魴緋鐨鯡僨灃鳧駙紱紼賻麩鮒鰒釓賅尷搟紺戇睪誥縞鋯紇鎘潁亙賡綆鯁詬緱覯詁轂鈷錮鴣鵠鶻鴰摑詿摜鸛鰥獷匭劌媯檜鮭鱖袞緄鯀堝咼幗槨蟈鉿闞絎頡灝顥訶闔蠣黌訌葒閎鱟滸鶘驊樺鏵奐繯鍰鯇鰉詼薈噦澮繢琿暉諢餛閽鈥鑊訐詰薺嘰嚌驥璣覬齏磯羈蠆躋霽鱭鯽郟浹鋏鎵蟯諫縑戔戩瞼鶼筧鰹韉絳韁撟嶠鷦鮫癤頜鮚巹藎饉縉贐覲剄涇逕弳脛靚鬮鳩鷲詎屨櫸颶鉅鋦窶齟錈鐫雋譎玨皸剴塏愾愷鎧鍇龕閌鈧銬騍緙軻鈳錁頷齦鏗嚳鄶噲膾獪髖誆誑鄺壙纊貺匱蕢憒聵簣閫錕鯤蠐崍徠淶瀨賚睞錸癩籟嵐欖斕鑭襤閬鋃嘮嶗銠鐒癆鰳誄縲儷酈壢藶蒞蘺嚦邐驪縭櫪櫟轢礪鋰鸝癘糲躒靂鱺鱧蘞奩瀲璉殮褳襝鰱魎繚釕鷯藺廩檁轔躪綾欞蟶鯪瀏騮綹鎦鷚蘢瀧瓏櫳朧礱僂蔞嘍嶁鏤瘺耬螻髏壚擼嚕閭瀘淥櫨櫓轤輅轆氌臚鸕鷺艫鱸臠孌欒鸞鑾圇犖玀濼欏腡鏍櫚褸鋝嘸嘜嬤榪勱縵鏝顙鰻麼捫燜懣鍆羋謐獼禰澠靦黽緲繆閔緡謨驀饃歿鏌鉬鐃訥鈮鯢輦鯰蔦裊隉蘗囁顢躡苧嚀聹儂噥駑釹儺謳慪甌蹣皰轡紕羆鈹諞駢縹嬪釙鏷鐠蘄騏綺榿磧頎頏鰭僉蕁慳騫繾槧鈐嬙檣戧熗錆鏘鏹羥蹌誚譙蕎繰磽蹺愜鍥篋鋟撳鯖煢蛺巰賕蟣鰍詘嶇闃覷鴝詮綣輇銓闋闕愨蕘嬈橈飪軔嶸蠑縟銣顰蜆颯毿糝繅嗇銫穡鎩鯊釃訕姍騸釤鱔坰殤觴厙灄畬詵諗瀋謚塒蒔弒軾貰鈰鰣綬攄紓閂鑠廝駟緦鍶鷥藪餿颼鎪謖穌誶蓀猻嗩脧闥鉈鰨鈦鮐曇鉭錟頇儻餳鐋鏜韜鋱緹鵜闐糶齠鰷慟鈄釷摶飩籜鼉媧膃紈綰輞諉幃闈溈潿瑋韙煒鮪閿萵齷鄔廡憮嫵騖鵡鶩餼鬩璽覡硤莧薟蘚峴獫嫻鷴癇蠔秈躚薌餉驤緗饗嘵瀟驍綃梟簫褻擷紲纈陘滎饈鵂詡頊諼鉉鏇謔澩鱈塤潯鱘埡婭椏氬厴贗儼兗讞懨閆釅魘饜鼴煬軺鷂鰩靨謁鄴曄燁詒囈嶧飴懌驛縊軼貽釔鎰鐿瘞艤銦癮塋鶯縈鎣攖嚶瀅瀠瓔鸚癭頦罌鏞蕕銪魷傴俁諛諭蕷崳飫閾嫗紆覦歟鈺鵒鷸齬櫞鳶黿鉞鄆蕓惲慍紜韞殞氳瓚趲鏨駔賾嘖幘簀譖繒譫詔釗謫輒鷓湞縝楨軫賑禎鴆諍崢鉦錚箏騭櫛梔軹輊贄鷙螄縶躓躑觶鍾紂縐佇櫧銖囀饌顳騅縋諑鐲諮緇輜貲眥錙齜鯔傯諏騶鯫鏃纘躦鱒訁譾郤猛氹阪壟堖垵墊檾蕒葤蓧蒓菇槁摣咤唚哢噝噅撅劈謔襆嶴脊仿僥獁麅餘餷饊饢楞怵懍爿漵灩混濫瀦淡寧糸絝緔瑉梘棬案橰櫫軲軤賫膁腖飈糊煆溜湣渺碸滾瞘鈈鉕鋣銱鋥鋶鐦鐧鍩鍀鍃錇鎄鎇鎿鐝鑥鑹鑔穭鶓鶥鸌癧屙瘂臒襇繈耮顬蟎麯鮁鮃鮎鯗鯝鯴鱝鯿鰠鰵鱅鞽韝齇';

  var EXTRA_TRAD_TO_SIMP = {
    '閒':'闲',
    '祇':'只',
    '彎':'弯','灣':'湾','鹹':'咸','陰':'阴','陰':'阴','袛':'只','裩':'裤','裡':'里','牆':'墙','鬆':'松','雖':'虽','歲':'岁','臺':'台',
    '態':'态','歎':'叹','湯':'汤','騰':'腾','題':'题','體':'体','鐵':'铁','聽':'听',
    '廳':'厅','萬':'万','網':'网','為':'为','衛':'卫','無':'无','霧':'雾','戲':'戏',
    '蝦':'虾','峽':'峡','狹':'狭','顯':'显','現':'现','鄉':'乡','響':'响','項':'项',
    '蕭':'萧','曉':'晓','協':'协','寫':'写','謝':'谢','鬚':'须','虛':'虚','許':'许',
    '軒':'轩','懸':'悬','學':'学','勳':'勋','詢':'询','尋':'寻','訊':'讯','顏':'颜',
    '艷':'艳','驗':'验','搖':'摇','遙':'遥','藥':'药','業':'业','醫':'医','遺':'遗',
    '頤':'颐','藝':'艺','議':'议','飲':'饮','隱':'隐','櫻':'樱','鷹':'鹰','蠅':'蝇',
    '贏':'赢','擁':'拥','詠':'咏','優':'优','憂':'忧','郵':'邮','猶':'犹','誘':'诱',
    '漁':'渔','魚':'鱼','娛':'娱','與':'与','語':'语','禦':'御','譽':'誉','淵':'渊',
    '圓':'圆','遠':'远','願':'愿','約':'约','躍':'跃','雲':'云','勻':'匀','隕':'陨',
    '醞':'酝','雜':'杂','載':'载','贊':'赞','贓':'赃','鑿':'凿','棗':'枣','責':'责',
    '擇':'择','則':'则','贈':'赠','齋':'斋','氈':'毡','輾':'辗','脹':'胀','蟄':'蛰',
    '陣':'阵','爭':'争','徵':'征','掙':'挣','證':'证','織':'织','職':'职','執':'执',
    '紙':'纸','摯':'挚','擲':'掷','終':'终','鐘':'钟','腫':'肿','週':'周','軸':'轴',
    '晝':'昼','驟':'骤','豬':'猪','諸':'诸','誅':'诛','燭':'烛','囑':'嘱','註':'注',
    '駐':'驻','專':'专','轉':'转','壯':'壮','狀':'状','錐':'锥','準':'准','濁':'浊',
    '茲':'兹','資':'资','綜':'综','蹤':'踪','總':'总','縱':'纵','鄒':'邹','憶':'忆',
    '祇':'只','願':'愿','學':'学','羣':'群','峯':'峰','髙':'高','卽':'即','眞':'真',
    '歴':'历','戶':'户','倫':'伦','偉':'伟','側':'侧','偵':'侦','偽':'伪','傳':'传',
    '傷':'伤','傭':'佣','債':'债','僅':'仅','僑':'侨','僕':'仆','僞':'伪','億':'亿',
    '儀':'仪','儐':'傧','儔':'俦','儘':'尽','償':'偿','儲':'储','儷':'俪','兒':'儿',
    '兌':'兑','兗':'兖','兗':'兖','蘭':'兰','興':'兴','與':'与','舉':'举','舊':'旧',
    '臨':'临','舉':'举','捨':'舍','掃':'扫','掛':'挂','掙':'挣','採':'采','掏':'掏',
    '掐':'掐','掙':'挣','捲':'卷','掍':'混','掎':'掎','掏':'掏','揀':'拣','揮':'挥',
    '換':'换','揚':'扬','揹':'背','揮':'挥','搆':'构','搗':'捣','搶':'抢','損':'损',
    '搖':'摇','搗':'捣','摯':'挚','撐':'撑','撈':'捞','撓':'挠','撥':'拨','撫':'抚',
    '撲':'扑','喬':'乔','喪':'丧','單':'单','喚':'唤','喪':'丧','喪':'丧','圍':'围',
    '園':'园','圓':'圆','圖':'图','團':'团','圓':'圆','塊':'块','塗':'涂','塢':'坞',
    '塤':'埙','塵':'尘','塹':'堑','塸':'欧','塼':'砖','塽':'塽','塿':'娄','墊':'垫',
    '墊':'垫','墜':'坠','墳':'坟','墜':'坠','墾':'垦','壇':'坛','壘':'垒','壞':'坏',
    '壟':'垄','壩':'坝','壽':'寿','壽':'寿','壽':'寿','壽':'寿','壽':'寿','壽':'寿'
  };

  function toSimplified(s) {
    if (!s) return s;
    if (t2sConverter) {
      try {
        var converted = t2sConverter(s);
        var result = '';
        for (var i = 0; i < converted.length; i++) {
          var ch = converted.charAt(i);
          result += EXTRA_TRAD_TO_SIMP[ch] || ch;
        }
        return result;
      } catch (e) {  }
    }
    var result = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (EXTRA_TRAD_TO_SIMP[ch]) {
        result += EXTRA_TRAD_TO_SIMP[ch];
        continue;
      }
      var idx = TRAD_CHARS.indexOf(ch);
      result += (idx >= 0) ? SIMP_CHARS.charAt(idx) : ch;
    }
    return result;
  }

  function toTraditional(s) {
    if (!s) return s;
    if (s2tConverter) {
      try { return s2tConverter(s); } catch (e) {  }
    }
    var result = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      var idx = SIMP_CHARS.indexOf(ch);
      result += (idx >= 0) ? TRAD_CHARS.charAt(idx) : ch;
    }
    return result;
  }
  function cleanSearchTitle(title) {
    if (!title) return title;
    var out = String(title)
      .replace(/^\s*\d{1,3}\s*[-.、_]\s*/, '')
      .replace(/^\s*track\s*[_ ]?\d+\s*[-_.\s]*/i, '')
      .replace(/[（(][^）)]*[）)]/g, '')
      .replace(/[【\[][^】\]]*[】\]]/g, '')
      .replace(/[《》〈〉「」『』]/g, '')
      .replace(/\.{2,}/g, ' ')
      .replace(/_{1,}/g, ' ')
      .trim();
    return out || String(title).trim();
  }

  var _normMemo = new Map();
  var _normMemoMax = 2000;
  function _memoGet(tag, s, fn) {
    var key = tag + ':' + s;
    var v = _normMemo.get(key);
    if (v !== undefined) return v;
    v = fn(s);
    if (_normMemo.size >= _normMemoMax) _normMemo.clear();
    _normMemo.set(key, v);
    return v;
  }
  var _stripRe = /[\s\-_\(\)\[\]【】（）《》〈〉「」『』<>{},，。!！?？'""''`~@#$%^&*+=\\/|.:：;；]/g;

  function normStr(s) {
    return _memoGet('s', String(s || ''), function(x) {
      return toSimplified(x).toLowerCase().replace(_stripRe, '');
    });
  }

  function normStrTrad(s) {
    return _memoGet('t', String(s || ''), function(x) {
      return toTraditional(x).toLowerCase().replace(_stripRe, '');
    });
  }

  function isTraditionalText(text) {
    if (!text) return false;
    return toSimplified(text) !== text;
  }

  function parenParts(title) {
    var out = [];
    var re = /[（(]([^）)]*)[）)]/g;
    var m;
    while ((m = re.exec(String(title || ''))) !== null) {
      var s = String(m[1] || '').trim();
      if (s) out.push(s);
    }
    return out;
  }

  function charOverlap(a, b) {
    if (!a || !b) return 0;
    var setA = {};
    for (var i = 0; i < a.length; i++) setA[a[i]] = true;
    var common = 0;
    for (var j = 0; j < b.length; j++) {
      if (setA[b[j]]) common++;
    }
    return common / Math.max(a.length, b.length);
  }

  function base64ToUtf8(b64) {
    try {
      var binary = atob(b64);
      var bytes = new Uint8Array(binary.length);
      for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return new TextDecoder('utf-8').decode(bytes);
    } catch (e) {
      return null;
    }
  }

  function krcToLrc(krcText) {
    if (!krcText) return null;
    var lines = krcText.split(/\r?\n/);
    var lrcLines = [];
    var metaRe = /^\[(language|ti|ar|al|hash|offset|sign):/i;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (!line.trim()) continue;
      if (metaRe.test(line)) continue;
      var m = /^\[(\d+),(\d+)\]\s*(.*)$/.exec(line);
      if (!m) continue;
      var startMs = parseInt(m[1], 10);
      var text = m[3];
      text = text.replace(/<\d+,\d+>/g, '').trim();
      if (!text) continue;
      var min = Math.floor(startMs / 60000);
      var sec = Math.floor((startMs % 60000) / 1000);
      var ms = Math.floor((startMs % 1000) / 10);
      var tag = '[' + min.toString().padStart(2, '0') + ':'
        + sec.toString().padStart(2, '0') + '.'
        + ms.toString().padStart(2, '0') + ']';
      lrcLines.push(tag + text);
    }
    return lrcLines.length > 0 ? lrcLines.join('\n') : null;
  }

  var CREDIT_LINE_RE = /^(作词|作詞|作曲|作词者|作詞者|作曲者|製作人|制作人|词曲|詞曲|词|詞|曲|编曲|編曲|编|編|制作|製作|监制|監製|出品人|出品|发行|發行|统筹|統籌|企划|企劃|企画|混音|录音师|錄音師|录音|錄音|母带|母帶|和声|和聲|合声|吉他|贝斯|贝司|钢琴|鋼琴|鼓|弦乐|弦樂|口琴|小提琴|大提琴|经纪人|經紀|艺人统筹|協力|协力|鸣谢|鳴謝|封面设计|插画|插畫|OP|SP)\s*[:：]/i;

  function isCreditOnlyLyric(lrc) {
    if (!lrc) return true;
    var lines = String(lrc).split(/\r?\n/);
    var real = 0;
    for (var i = 0; i < lines.length; i++) {
      var text = lines[i].replace(/\[[^\]]*\]/g, '').trim();
      if (!text) continue;
      if (CREDIT_LINE_RE.test(text)) continue;
      real++;
    }
    return real === 0;
  }

  function mergeBilingualLrc(originalLrc, translatedLrc) {
    if (!translatedLrc || !translatedLrc.trim()) return originalLrc;

    function parseLrc(lrc) {
      var lines = lrc.split(/[\r\n]+/);
      var map = {};
      var times = [];
      var meta = [];
      var timeRe = /\[(\d+):(\d+)(?:[.:](\d+))?\]/g;
      var metaRe = /^\[(ti|ar|al|by|offset|length|re|ve):/i;

      for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        if (!line.trim()) continue;
        if (metaRe.test(line)) { meta.push(line); continue; }
        var text = line.replace(/\[\d+:\d+(?:[.:]\d+)?\]/g, '').trim();
        if (!text) continue;
        var match;
        timeRe.lastIndex = 0;
        while ((match = timeRe.exec(line)) !== null) {
          var min = parseInt(match[1], 10);
          var sec = parseInt(match[2], 10);
          var ms = match[3] ? parseInt(match[3], 10) : 0;
          var time = min * 60 + sec + (ms < 100 ? ms / 100 : ms / 1000);
          var key = time.toFixed(2);
          if (!map[key]) { map[key] = text; times.push(time); }
        }
      }
      times.sort(function(a, b) { return a - b; });
      return { map: map, times: times, meta: meta };
    }

    var orig = parseLrc(originalLrc);
    var trans = parseLrc(translatedLrc);

    var allTimes = {};
    for (var i = 0; i < orig.times.length; i++) allTimes[orig.times[i].toFixed(2)] = orig.times[i];
    for (var i = 0; i < trans.times.length; i++) allTimes[trans.times[i].toFixed(2)] = trans.times[i];

    var sortedTimes = [];
    for (var k in allTimes) { if (allTimes.hasOwnProperty(k)) sortedTimes.push(allTimes[k]); }
    sortedTimes.sort(function(a, b) { return a - b; });

    var result = [];
    for (var i = 0; i < orig.meta.length; i++) result.push(orig.meta[i]);
    for (var i = 0; i < sortedTimes.length; i++) {
      var time = sortedTimes[i];
      var key = time.toFixed(2);
      var min = Math.floor(time / 60);
      var sec = Math.floor(time % 60);
      var ms = Math.floor((time % 1) * 100);
      var tag = '[' + (min < 10 ? '0' : '') + min + ':'
        + (sec < 10 ? '0' : '') + sec + '.'
        + (ms < 10 ? '0' : '') + ms + ']';
      if (orig.map[key]) result.push(tag + orig.map[key]);
      if (trans.map[key]) result.push(tag + trans.map[key]);
    }
    return result.length > 0 ? result.join('\n') : originalLrc;
  }

  function calcFieldScore(tNorm, rNorm, fullScore, containScore, overlapScore) {
    if (!tNorm || !rNorm) return 0;
    if (tNorm === rNorm) return fullScore;
    if (tNorm.indexOf(rNorm) >= 0 || rNorm.indexOf(tNorm) >= 0) return containScore;
    return Math.round(charOverlap(tNorm, rNorm) * overlapScore);
  }

  function splitArtists(artist) {
    if (!artist) return [];
    return String(artist)
      .split(/[,，&;；/\\]|\s+and\s+|\s+feat(?:uring)?\.?\s+|\s+×\s+|\s+vs\.?\s+/i)
      .map(function(s) { return s.trim(); })
      .filter(function(s) { return s.length > 0; });
  }

  function artistsIntersect(tArtists, rArtists) {
    if (!tArtists.length || !rArtists.length) return false;
    for (var ti = 0; ti < tArtists.length; ti++) {
      var tNorm = normStr(tArtists[ti]);
      if (!tNorm) continue;
      for (var ri = 0; ri < rArtists.length; ri++) {
        var rNorm = normStr(rArtists[ri]);
        if (!rNorm) continue;
        if (tNorm === rNorm || tNorm.indexOf(rNorm) >= 0 || rNorm.indexOf(tNorm) >= 0) {
          return true;
        }
      }
    }
    return false;
  }

  function calcMatchScore(track, result) {
    var score = 0;

    var tTitleS = normStr(track.title);
    var rTitleS = normStr(result.title);
    var tTitleT = normStrTrad(track.title);
    var rTitleT = normStrTrad(result.title);
    var titleScoreS = calcFieldScore(tTitleS, rTitleS, 50, 35, 30);
    var titleScoreT = calcFieldScore(tTitleT, rTitleT, 50, 35, 30);
    score += Math.max(titleScoreS, titleScoreT);

    var tArtists = splitArtists(track.artist);
    var rArtists = splitArtists(result.artist);
    if (artistsIntersect(tArtists, rArtists)) {
      score += 30;
    } else {
      var tArtistS = normStr(track.artist);
      var rArtistS = normStr(result.artist);
      var tArtistT = normStrTrad(track.artist);
      var rArtistT = normStrTrad(result.artist);
      var artistScoreS = calcFieldScore(tArtistS, rArtistS, 30, 20, 15);
      var artistScoreT = calcFieldScore(tArtistT, rArtistT, 30, 20, 15);
      score += Math.max(artistScoreS, artistScoreT);
    }

    if (track.duration && result.duration && track.duration > 0 && result.duration > 0) {
      var diff = Math.abs(track.duration - result.duration);
      if (diff <= 2) score += 20;
      else if (diff <= 5) score += 15;
      else if (diff <= 10) score += 8;
      else if (diff <= 20) score += 3;
    }

    return score;
  }

  async function httpGet(invokeFn, url, headers, timeoutMs, withStatus) {
    var to = timeoutMs || CONFIG.requestTimeout;
    var fbApi = (typeof window !== 'undefined') && (window.fb || window.fb2k);
    if (fbApi && fbApi.http && typeof fbApi.http.request === 'function') {
      try {
        var resp = await fbApi.http.request(url, {
          responseType: 'text',
          timeout: to,
          headers: headers || {}
        });
        if (resp && resp.status === 200 && resp.body) return withStatus ? { status: 200, body: resp.body } : resp.body;
        if (withStatus) return { status: (resp && resp.status) || 0, body: (resp && resp.body) || '', error: resp && resp.error, headers: (resp && resp.headers) || null };

        return null;
      } catch (e) {
        if (withStatus) return { status: 0, body: '', error: e && e.message };

        return null;
      }
    }
    try {
      var r = await invokeFn('http.get', {
        url: url,
        async: false,
        timeout: to,
        headers: headers || {}
      });
      if (r && r.success && r.status === 200 && r.body) {
        return withStatus ? { status: 200, body: r.body } : r.body;
      }
      if (withStatus) return { status: (r && r.status) || 0, body: (r && r.body) || '', error: r && r.error, headers: (r && r.headers) || null };

      return null;
    } catch (e) {
      if (withStatus) return { status: 0, body: '', error: e && e.message };

      return null;
    }
  }

  var NeteaseSource = {
    name: 'netease',
    label: '网易云音乐',
    async search(invokeFn, title, artist) {
      var keyword = (artist ? artist + ' ' : '') + title;
      var url = 'https://music.163.com/api/search/get?s='
        + encodeURIComponent(keyword) + '&type=1&limit=' + CONFIG.searchLimit;
      var body = await httpGet(invokeFn, url, {
        'Referer': 'https://music.163.com/',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      });
      if (!body) return [];
      try {
        var data = JSON.parse(body);
        var songs = (data && data.result && data.result.songs) || [];
        return songs.map(function (s) {
          var artists = (s.artists || []).map(function (a) { return a.name; }).join(',');
          return {
            id: s.id,
            title: s.name,
            artist: artists,
            duration: s.duration ? s.duration / 1000 : 0,
            album: (s.album && s.album.name) || ''
          };
        });
      } catch (e) {
        return [];
      }
    },
    async getLyric(invokeFn, songId) {
      var url = 'https://music.163.com/api/song/lyric?id=' + songId + '&lv=-1&kv=-1&tv=-1';
      var body = await httpGet(invokeFn, url, {
        'Referer': 'https://music.163.com/',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      });
      if (!body) return null;
      try {
        var data = JSON.parse(body);
        var lrc = (data.lrc && data.lrc.lyric) || '';
        if (!lrc || /暂无歌词|纯音乐| instrumental/i.test(lrc)) return null;
        if (isCreditOnlyLyric(lrc)) {
          return null;
        }
        var tlyric = (data.tlyric && data.tlyric.lyric) || '';
        var tlyricVer = (data.tlyric && data.tlyric.version) || 0;
        var hasTranslation = false;
        if (tlyric && tlyric.trim() && !/^\s*$/.test(tlyric) && tlyricVer !== 0) {
          lrc = mergeBilingualLrc(lrc, tlyric);
          hasTranslation = true;
        }
        return { text: lrc.trim(), hasTranslation: hasTranslation };
      } catch (e) {
        return null;
      }
    }
  };

  var QQMusicSource = {
    name: 'qqmusic',
    label: 'QQ音乐',
    async search(invokeFn, title, artist) {
      var keyword = title + (artist ? ' ' + artist : '');
      var url = 'http://c.y.qq.com/soso/fcgi-bin/client_search_cp?format=json&n='
        + CONFIG.searchLimit + '&p=0&w=' + encodeURIComponent(keyword) + '&cr=1&g_tk=5381';
      var body = await httpGet(invokeFn, url, {
        'Referer': 'https://y.qq.com/',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      });
      if (!body) return [];
      try {
        var data = JSON.parse(body);
        var list = (data && data.data && data.data.song && data.data.song.list) || [];
        return list.map(function (s) {
          var singers = (s.singer || []).map(function (a) { return a.name; }).join(',');
          return {
            id: s.songmid || (s.songid != null ? String(s.songid) : ''),
            title: s.songname || '',
            artist: singers,
            duration: s.interval || 0,
            album: s.albumname || ''
          };
        }).filter(function (s) { return s.id; });
      } catch (e) {
        return [];
      }
    },
    async getLyric(invokeFn, songId) {
      var url = 'http://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid='
        + encodeURIComponent(songId) + '&pcachetime=' + Date.now()
        + '&g_tk=5381&loginUin=0&hostUin=0&inCharset=utf8&outCharset=utf-8'
        + '&notice=0&platform=yqq&needNewCode=1&format=json';
      var body = await httpGet(invokeFn, url, {
        'Referer': 'https://y.qq.com/',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      });
      if (!body) return null;
      try {
        var data = JSON.parse(body);
        var b64lyric = data.lyric || '';
        if (!b64lyric) return null;
        var lyric = base64ToUtf8(b64lyric);
        if (!lyric || /暂无歌词|纯音乐|^\s*$/i.test(lyric)) return null;
        if (isCreditOnlyLyric(lyric)) {
          return null;
        }
        var hasTranslation = false;
        var b64trans = data.trans;
        if (b64trans && String(b64trans).trim()) {
          var trans = base64ToUtf8(b64trans);
          if (trans && trans.trim()) {
            lyric = mergeBilingualLrc(lyric, trans);
            hasTranslation = true;
          }
        }
        return { text: lyric.trim(), hasTranslation: hasTranslation };
      } catch (e) {
        return null;
      }
    }
  };

  var KugouSource = {
    name: 'kugou',
    label: '酷狗音乐',
    async search(invokeFn, title, artist, duration) {
      var keyword = (artist ? artist + '-' : '') + title;
      var durMs = duration ? Math.round(duration * 1000) : 0;
      var url = 'http://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword='
        + encodeURIComponent(keyword) + '&duration=' + durMs + '&hash=';
      var body = await httpGet(invokeFn, url, {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      });
      if (!body) return [];
      try {
        var data = JSON.parse(body);
        var candidates = data.candidates || [];
        return candidates.map(function (c) {
          if (!c.id || !c.accesskey) return null;
          return {
            id: c.id + '|' + c.accesskey,
            title: c.song || '',
            artist: c.singer || '',
            duration: c.duration ? c.duration / 1000 : 0,
            album: ''
          };
        }).filter(function (c) { return c !== null; });
      } catch (e) {
        return [];
      }
    },
    async getLyric(invokeFn, songId) {
      var parts = String(songId).split('|');
      if (parts.length < 2) return null;
      var id = parts[0];
      var accesskey = parts[1];
      var url = 'http://lyrics.kugou.com/download?ver=1&client=pc&id='
        + id + '&accesskey=' + encodeURIComponent(accesskey) + '&fmt=krc&charset=utf8';
      var body = await httpGet(invokeFn, url, {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      });
      if (!body) return null;
      try {
        var data = JSON.parse(body);
        var content = data.content || '';
        if (!content) {
          return null;
        }
        var krcText = base64ToUtf8(content);
        if (!krcText) return null;
        var lrc = krcToLrc(krcText);
        if (!lrc || /暂无歌词|纯音乐|^\s*$/i.test(lrc)) return null;
        if (isCreditOnlyLyric(lrc)) {
          return null;
        }

        return { text: lrc.trim(), hasTranslation: false };
      } catch (e) {
        return null;
      }
    }
  };

  var LRCLIB_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) FPrism-WUI/1.0 (foobar2000 WebView2 theme)',
    'Accept': 'application/json',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'Referer': 'https://lrclib.net/'
  };
  function _lrclibHardFail(resp) {
    var st = (resp && resp.status) || 0;
    return st === 0 || st >= 500;
  }
  function _mapLrclibCandidate(r) {
    if (!r || r.id == null) return null;
    return {
      id: r.id,
      title: r.trackName || r.name || '',
      artist: r.artistName || '',
      duration: (typeof r.duration === 'number') ? r.duration : 0,
      album: r.albumName || '',
      instrumental: r.instrumental === true
    };
  }
  var LrclibSource = {
    name: 'lrclib',
    label: 'lrclib.net',
    async search(invokeFn, title, artist, duration, album) {
      var out = [];
      var durStr = duration ? String(Math.round(duration)) : '';
      var getUrl = 'https://lrclib.net/api/get?artist_name=' + encodeURIComponent(artist || '')
        + '&track_name=' + encodeURIComponent(title || '')
        + (album ? '&album_name=' + encodeURIComponent(album) : '')
        + (durStr ? '&duration=' + durStr : '');
      var resp = await httpGet(invokeFn, getUrl, LRCLIB_HEADERS, CONFIG.lrclibTimeout, true);
      var hardFail = _lrclibHardFail(resp);
      if (resp.status === 200 && resp.body) {
        try {
          var one = _mapLrclibCandidate(JSON.parse(resp.body));
          if (one) out.push(one);
        } catch (e) {  }
      }
      if (!out.length && !hardFail) {
        var tries = [artist, ''];
        for (var t = 0; t < tries.length && !out.length; t++) {
          var sUrl = 'https://lrclib.net/api/search?track_name=' + encodeURIComponent(title || '')
            + (album ? '&album_name=' + encodeURIComponent(album) : '')
            + (tries[t] ? '&artist_name=' + encodeURIComponent(tries[t]) : '');
          var sResp = await httpGet(invokeFn, sUrl, LRCLIB_HEADERS, CONFIG.lrclibTimeout, true);
          if (_lrclibHardFail(sResp)) break;
          if (sResp.status !== 200 || !sResp.body) continue;
          try {
            var list = JSON.parse(sResp.body);
            if (Array.isArray(list) && list.length) {
              out = list.map(_mapLrclibCandidate).filter(function (c) { return c !== null; });
            }
          } catch (e) {  }
        }
      }
      return out.filter(function (c) {
        if (c.instrumental) return false;
        if (duration > 0 && c.duration > 0) return Math.abs(c.duration - duration) <= 3;
        return true;
      });
    },
    async getLyric(invokeFn, songId) {
      var url = 'https://lrclib.net/api/get/' + encodeURIComponent(songId);
      var resp = await httpGet(invokeFn, url, LRCLIB_HEADERS, CONFIG.lrclibTimeout, true);
      if (resp.status !== 200 || !resp.body) return null;
      try {
        var d = JSON.parse(resp.body);
        if (!d || d.instrumental === true) return null;
        var lrc = (d.syncedLyrics || '').trim();
        if (lrc) {
          if (isCreditOnlyLyric(lrc)) {
            return null;
          }
          return { text: lrc, hasTranslation: false };
        }
        var plain = (d.plainLyrics || '').trim();
        if (!plain || /暂无歌词|纯音乐/i.test(plain)) return null;

        return { text: plain, hasTranslation: false };
      } catch (e) {
        return null;
      }
    }
  };

  function detectRegion() {
    if (CONFIG.lyricRegion && CONFIG.lyricRegion !== 'auto') return CONFIG.lyricRegion;
    try {
      var cached = localStorage.getItem('fprism.lyricRegion');
      if (cached) return cached;
    } catch (e) {  }
    var region = 'intl';
    try {
      var lang = (navigator.languages && navigator.languages[0]) || navigator.language || '';
      var tz = '';
      try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e2) {  }
      var isZh = /^zh/i.test(lang);
      var cnTz = /^Asia\/(Shanghai|Chongqing|Urumqi|Harbin|Kashgar)$/i.test(tz);
      region = (isZh && cnTz) ? 'cn' : (isZh ? 'zh-abroad' : 'intl');
    } catch (e3) {  }
    try { localStorage.setItem('fprism.lyricRegion', region); } catch (e4) {  }
    return region;
  }

  function trackIsCjk(track) {
    var s = ((track && track.title) || '') + ' ' + ((track && track.artist) || '');
    return /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(s);
  }

  function buildSourceOrder(track) {
    var region = detectRegion();
    if (region === 'cn') return [NeteaseSource, QQMusicSource, KugouSource, LrclibSource];
    if (trackIsCjk(track)) return [NeteaseSource, QQMusicSource, KugouSource, LrclibSource];
    return [LrclibSource, NeteaseSource, QQMusicSource, KugouSource];
  }

  function computeEffectiveThreshold(track, cands) {
    var effectiveThreshold = CONFIG.matchThreshold;
    if (!cands || !cands.length) return effectiveThreshold;
    for (var ti = 0; ti < cands.length; ti++) {
      var tc = cands[ti];
      if (tc.score >= 50 && tc.score < CONFIG.matchThreshold) {
        var tArtCheck = normStr(track.artist);
        var rArtCheck = normStr(tc.artist);
        if (tArtCheck && rArtCheck && rArtCheck.indexOf(tArtCheck) >= 0 && rArtCheck !== tArtCheck) {
          effectiveThreshold = 50;

          return effectiveThreshold;
        }
      }
    }
    var tTitleCheck = normStr(track.title);
    if (tTitleCheck) {
      for (var ai = 0; ai < cands.length; ai++) {
        var ac = cands[ai];
        if (ac.score >= 50 && ac.score < CONFIG.matchThreshold &&
            normStr(ac.title) === tTitleCheck) {
          effectiveThreshold = 50;

          return effectiveThreshold;
        }
      }
    }
    var tTitleInc = normStr(track.title);
    if (tTitleInc) {
      for (var bi = 0; bi < cands.length; bi++) {
        var bc = cands[bi];
        if (bc.score < 50 || bc.score >= CONFIG.matchThreshold) continue;
        var cTitleInc = normStr(bc.title);
        if (!cTitleInc) continue;
        var shorter = tTitleInc.length <= cTitleInc.length ? tTitleInc : cTitleInc;
        var longer = tTitleInc.length <= cTitleInc.length ? cTitleInc : tTitleInc;
        if (shorter.length >= 4 && longer.indexOf(shorter) >= 0) {
          effectiveThreshold = 50;

          return effectiveThreshold;
        }
      }
    }
    var romLocal = normStr(track.title);
    var romLocalClean = normStr(cleanSearchTitle(track.title));
    if (romLocal || romLocalClean) {
      for (var romI = 0; romI < cands.length; romI++) {
        var romC = cands[romI];
        if (romC.score < 50 || romC.score >= CONFIG.matchThreshold) continue;
        var romParts = parenParts(romC.title);
        var romHit = false;
        for (var romJ = 0; romJ < romParts.length; romJ++) {
          var romP = normStr(romParts[romJ]);
          if (romP && romP.length >= 3 && (romP === romLocal || romP === romLocalClean)) { romHit = true; break; }
        }
        if (romHit) {
          effectiveThreshold = 50;

          return effectiveThreshold;
        }
      }
    }
    var ovLocal = normStr(track.title);
    if (ovLocal && ovLocal.length >= 4) {
      for (var ovI = 0; ovI < cands.length; ovI++) {
        var ovC = cands[ovI];
        if (ovC.score < 50 || ovC.score >= CONFIG.matchThreshold) continue;
        var ovTitle = normStr(ovC.title);
        if (!ovTitle || ovTitle.length < 4) continue;
        var ovRatio = ovTitle.length >= ovLocal.length ? (ovTitle.length / ovLocal.length) : (ovLocal.length / ovTitle.length);
        if (ovRatio <= 1.6 && charOverlap(ovLocal, ovTitle) >= 0.85) {
          effectiveThreshold = 50;

          return effectiveThreshold;
        }
      }
    }
    return effectiveThreshold;
  }

  function _encodeXmlAttr(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/\r\n/g, '&#13;&#10;')
      .replace(/\n/g, '&#13;&#10;')
      .replace(/\r/g, '&#13;');
  }
  async function _saveToSacdXml(track, lrc, invokeFn) {
    try {
      var path = String(track.path || '');
      if (!/\.iso(\||$)/i.test(path)) return false;
      var basePath = path.replace(/^file:\/{1,3}/i, '').replace(/\|.*$/, '');
      var xmlPath = basePath.replace(/\.[^.]+$/, '') + '.xml';
      var exist = await invokeFn('file.exists', { path: xmlPath }).catch(function() { return null; });
      var xml = '';
      if (exist && exist.exists) {
        var xmlRes = await invokeFn('file.read', { path: xmlPath }).catch(function() { return null; });
        if (xmlRes && xmlRes.content) xml = xmlRes.content;
      }
      var subSong = -1;
      var subMatch = /subsong:(\d+)/i.exec(path);
      if (subMatch) subSong = parseInt(subMatch[1], 10);
      if (isNaN(subSong) && track.subsong != null) subSong = parseInt(track.subsong, 10);
      var trackNum = '';
      try {
        var tn = await invokeFn('titleformat.eval', { pattern: '%tracknumber%', path: path });
        if (tn && tn.result) trackNum = String(tn.result).trim().replace(/^0+(?=\d)/, '');
      } catch (e) {}
      var tTitle = String(track.title || '').trim().toLowerCase();
      var trackRe = /<track\s+[^>]*>[\s\S]*?<\/track>/g;
      var match, foundTrack = null;
      while ((match = trackRe.exec(xml)) !== null) {
        var tStr = match[0];
        if (subSong >= 0) {
          var idMatch = /<track\s+id="(\d+)"/.exec(tStr);
          if (idMatch && idMatch[1] === String(subSong)) { foundTrack = match; break; }
        }
        if (trackNum) {
          var tnMatch = /<meta\s+name="TRACKNUMBER"\s+value="([^"]*)"/.exec(tStr);
          if (tnMatch && tnMatch[1].trim().replace(/^0+(?=\d)/, '') === trackNum) { foundTrack = match; break; }
        }
        if (tTitle) {
          var titleMatch = /<meta\s+name="TITLE"\s+value="([^"]*)"/.exec(tStr);
          if (titleMatch && titleMatch[1].trim().toLowerCase() === tTitle) { foundTrack = match; break; }
        }
      }
      if (!foundTrack) {
        var _effTn = (trackNum && trackNum !== '?') ? trackNum : (subSong >= 0 ? String(subSong + 1) : '');
        var block = _buildSacdTrackBlock({
          id: subSong >= 0 ? subSong : (track.subsong != null ? track.subsong : ''),
          trackNum: _effTn,
          title: track.title || '',
          artist: track.artist || '',
          album: track.album || '',
          lyrics: lrc
        });
        var outXml;
        if (xml) {
          var lastClose = xml.lastIndexOf('</');
          outXml = lastClose > 0
            ? xml.slice(0, lastClose) + block + '\n' + xml.slice(lastClose)
            : xml + '\n' + block;
        } else {
          outXml = '<?xml version="1.0" encoding="UTF-8"?>\n<SACD generated="fprism-wui">\n' + block + '\n</SACD>\n';
        }
        var wNew = await invokeFn('file.write', { path: xmlPath, content: outXml }).catch(function(e) {
          return { success: false, error: (e && e.message) || String(e) };
        });
        return !!(wNew && (wNew.success || wNew.ok));
      }
      var oldTrack = foundTrack[0];
      var encoded = _encodeXmlAttr(lrc);
      var newTrack;
      var lyricsRe = /<meta\s+name="LYRICS"\s+value="[^"]*"\s*\/>/;
      if (lyricsRe.test(oldTrack)) {
        newTrack = oldTrack.replace(lyricsRe, '<meta name="LYRICS" value="' + encoded + '"/>');
      } else {
        newTrack = oldTrack.replace(/(<track\s+[^>]*>)/, '$1<meta name="LYRICS" value="' + encoded + '"/>');
      }
      if (newTrack === oldTrack) return false;
      var newXml = xml.substring(0, foundTrack.index) + newTrack + xml.substring(foundTrack.index + oldTrack.length);
      var writeRes = await invokeFn('file.write', { path: xmlPath, content: newXml }).catch(function() { return null; });
      var ok = !!(writeRes && (writeRes.success || writeRes.ok));

      return ok;
    } catch (e) {
      return false;
    }
  }

  function _isAbsoluteFsPath(p) {
    var s = String(p == null ? '' : p);
    if (!s) return false;
    if (/^file-relative:\/\//i.test(s)) return false;
    return /^[a-zA-Z]:[\\/]/.test(s) || /^\\\\/.test(s);
  }

  function _safeLrcName(name) {
    var s = String(name == null ? '' : name);
    s = s.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
    s = s.replace(/\s+$/, '').replace(/\.+$/, '');
    s = s.trim();
    return s || 'lyrics';
  }

  function _isPlaceholderTitle(t) {
    var s = String(t || '').trim();
    if (!s) return true;
    if (/^track\s*\d+$/i.test(s)) return true;
    if (/^(unknown|未知|untitled)$/i.test(s)) return true;
    return false;
  }

  function _pickTrackMetaFromXml(xmlText, track) {
    try {
      var doc = new DOMParser().parseFromString(xmlText, 'text/xml');
      if (!doc || doc.querySelector('parsererror')) return null;
      var trackEls = doc.querySelectorAll('track');
      if (!trackEls.length) return null;
      var subSong = -1;
      var sm = /subsong:(\d+)/i.exec(String(track.handle || track.path || track.fullPath || track.id || ''));
      if (sm) subSong = parseInt(sm[1], 10);
      if (isNaN(subSong) && track.subsong != null) subSong = parseInt(track.subsong, 10);
      var mv = function (el, name) {
        var m = el && el.querySelector('meta[name="' + name + '"]');
        if (!m) return '';
        return m.getAttribute('value') || m.getAttribute('content') || m.textContent || '';
      };
      var norm = function (s) { return String(s || '').trim().replace(/\s+/g, ' ').toLowerCase(); };
      var tTitle = norm(track.title);
      var i, el;
      for (i = 0; i < trackEls.length; i++) {
        el = trackEls[i];
        var idAttr = el.getAttribute && el.getAttribute('id');
        if (subSong >= 0 && idAttr && String(subSong) === String(idAttr).trim()) {
          return { title: mv(el, 'TITLE'), artist: mv(el, 'ARTIST'), album: mv(el, 'ALBUM') };
        }
      }
      if (tTitle && !_isPlaceholderTitle(tTitle)) {
        for (i = 0; i < trackEls.length; i++) {
          el = trackEls[i];
          if (norm(mv(el, 'TITLE')) === tTitle) {
            return { title: mv(el, 'TITLE'), artist: mv(el, 'ARTIST'), album: mv(el, 'ALBUM') };
          }
        }
      }
      return null;
    } catch (e) { return null; }
  }

  async function _fixIsoTrackMeta(track, invokeFn) {
    try {
      if (!track) return track;
      var rawPath = String(track.handle || track.path || track.absolutePath || track.fullPath || '').replace(/^file:\/{1,3}/i, '');
      if (!/\.iso(\||$)/i.test(rawPath)) return track;
      var badTitle = _isPlaceholderTitle(track.title);
      var noArtist = !String(track.artist || '').trim();
      var noAlbum = !String(track.album || '').trim();
      if (!badTitle && !noArtist && !noAlbum) return track;

      var meta = null;
      var base = String(track.absolutePath || track.path || '').replace(/^file:\/{1,3}/i, '').replace(/\|.*$/, '');
      var xmlPath = base.replace(/\.[^.]+$/, '') + '.xml';
      var ex = await invokeFn('file.exists', { path: xmlPath }).catch(function () { return null; });
      if (ex && ex.exists) {
        var rr = await invokeFn('file.read', { path: xmlPath }).catch(function () { return null; });
        if (rr && rr.content) meta = _pickTrackMetaFromXml(rr.content, track);
      }
      var rdPath = String(track.handle || track.absolutePath || track.fullPath || track.path || '').replace(/^file:\/{1,3}/i, '');
      var sub = track.subsong;
      if (sub == null) {
        var sm2 = /subsong:(\d+)/i.exec(String(track.handle || track.fullPath || track.id || track.path || ''));
        if (sm2) sub = parseInt(sm2[1], 10);
      }
      if (!/\|subsong:/i.test(rdPath) && sub != null && sub > 0) rdPath = rdPath.replace(/\|.*$/, '') + '|subsong:' + sub;

      if (!meta) {
        if (/\.iso(\||$)/i.test(rdPath)) {
          var rawRes = await invokeFn('metadata.readRaw', { path: rdPath }).catch(function () { return null; });
          if (rawRes && rawRes.success && rawRes.tags) {
            var tg = rawRes.tags;
            var gv = function (k) {
              var v = tg[k];
              if (v == null) v = tg[k.toLowerCase()];
              if (v == null) v = tg[k.toUpperCase()];
              return v == null ? '' : (Array.isArray(v) ? String(v[0] || '') : String(v));
            };
            meta = { title: gv('TITLE'), artist: gv('ARTIST') || gv('ALBUMARTIST'), album: gv('ALBUM') };
          }
        }
      }
      if (!String(track.artist || '').trim() || !String(track.album || '').trim()) {
        var tfEval = async function (pattern) {
          try {
            var r = await invokeFn('titleformat.eval', {
              path: rdPath || String(track.path || ''), pattern: pattern
            });
            return (r && r.result) ? String(r.result).trim() : '';
          } catch (e) { return ''; }
        };
        if (!String(track.artist || '').trim()) {
          var tfArtist = await tfEval('%artist%');
          if (!tfArtist || tfArtist === '?') tfArtist = await tfEval('%album artist%');
          if (tfArtist && tfArtist !== '?') { meta = meta || {}; if (!meta.artist) meta.artist = tfArtist; }
        }
        if (!String(track.album || '').trim()) {
          var tfAlbum = await tfEval('%album%');
          if (tfAlbum && tfAlbum !== '?') { meta = meta || {}; if (!meta.album) meta.album = tfAlbum; }
        }
      }

      if (meta) {
        if (badTitle && meta.title) { track.title = meta.title;  }
        if (noArtist && meta.artist) { track.artist = meta.artist;  }
        if (noAlbum && meta.album) { track.album = meta.album;  }
      }
      return track;
    } catch (e) { return track; }
  }

  function _buildSacdTrackBlock(o) {
    var id = (o.id != null && o.id !== '' && !isNaN(o.id)) ? String(o.id) : (o.trackNum || '1');
    var enc = function (v) { return _encodeXmlAttr(v == null ? '' : String(v)); };
    return '  <track id="' + enc(id) + '">\n'
      + '    <meta name="TITLE" value="' + enc(o.title) + '"/>\n'
      + '    <meta name="ARTIST" value="' + enc(o.artist) + '"/>\n'
      + '    <meta name="ALBUM" value="' + enc(o.album) + '"/>\n'
      + '    <meta name="TRACKNUMBER" value="' + enc(o.trackNum) + '"/>\n'
      + '    <meta name="LYRICS" value="' + enc(o.lyrics) + '"/>\n'
      + '  </track>';
  }

  async function _fetchSacdXmlLyrics(track, invokeFn) {
    if (typeof track === 'function') {
      invokeFn = track;
      try {
        track = _unwrapTrack(await invokeFn('playback.getCurrentTrack'));
      } catch(e) { return null; }
    }
    try {
      var path = String(track.path || '');
      if (!/\.iso(\||$)/i.test(path)) return null;
      var absPath = String(track.absolutePath || path);
      if (/^file-relative:\/\//i.test(absPath)) {
        try {
          var _c2 = _unwrapTrack(await invokeFn('playback.getCurrentTrack'));
          if (_c2 && _c2.absolutePath) absPath = _c2.absolutePath;
        } catch(e) {}
      }
      var basePath = absPath.replace(/^file:\/{1,3}/i, '').replace(/^file-relative:\/\//i, '').replace(/\|.*$/, '');
      var xmlPath = basePath.replace(/\.[^.]+$/, '') + '.xml';
      var exist = await invokeFn('file.exists', { path: xmlPath }).catch(function() { return null; });
      if (!exist || !exist.exists) return null;
      var xmlRes = await invokeFn('file.read', { path: xmlPath }).catch(function() { return null; });
      if (!xmlRes || !xmlRes.content) return null;
      var xml = xmlRes.content;
      var subSong = -1;
      if (track.subsong != null) subSong = parseInt(String(track.subsong), 10);
      if (subSong < 0) {
        var subMatch = /subsong:(\d+)/i.exec(path);
        if (subMatch) subSong = parseInt(subMatch[1], 10);
      }
      var trackNum = '';
      try {
        var tn = await invokeFn('titleformat.eval', { pattern: '%tracknumber%', path: path });
        if (tn && tn.result) trackNum = String(tn.result).trim().replace(/^0+(?=\d)/, '');
      } catch (e) {}
      var tTitle = String(track.title || '').trim().toLowerCase();
      var trackRe = /<track\s+[^>]*>[\s\S]*?<\/track>/g;
      var match, foundTrack = null;
      while ((match = trackRe.exec(xml)) !== null) {
        var tStr = match[0];
        if (subSong >= 0) {
          var idMatch = /<track\s+id="(\d+)"/.exec(tStr);
          if (idMatch && idMatch[1] === String(subSong)) { foundTrack = tStr; break; }
        }
        if (!foundTrack && trackNum) {
          var tnMatch = /<meta\s+name="TRACKNUMBER"\s+value="([^"]*)"/.exec(tStr);
          if (tnMatch && tnMatch[1].trim().replace(/^0+(?=\d)/, '') === trackNum) { foundTrack = tStr; break; }
        }
        if (!foundTrack && tTitle) {
          var titleMatch = /<meta\s+name="TITLE"\s+value="([^"]*)"/.exec(tStr);
          if (titleMatch && titleMatch[1].trim().toLowerCase() === tTitle) { foundTrack = tStr; break; }
        }
      }
      if (!foundTrack) return null;
      var lyricsMatch = /<meta\s+name="LYRICS"\s+value="([^"]*)"\s*\/>/.exec(foundTrack);
      if (!lyricsMatch) return null;
      var raw = lyricsMatch[1];
      var decoded = raw
        .replace(/&amp;#13;&amp;#10;/g, '\r\n')
        .replace(/&amp;#10;/g, '\n')
        .replace(/&amp;#13;/g, '\r')
        .replace(/&#13;&#10;/g, '\r\n')
        .replace(/&#10;/g, '\n')
        .replace(/&#13;/g, '\r')
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
      if (decoded.length < 10) return null;
      return decoded;
    } catch (e) {
      return null;
    }
  }

  async function autoFetchLyrics(track, invokeFn) {
    if (!track) {
      return { success: false, reason: 'no_track_info' };
    }
    if (!invokeFn) {
      return { success: false, reason: 'no_invoke' };
    }

    await _fixIsoTrackMeta(track, invokeFn);

    if (!track.title) {
      return { success: false, reason: 'no_track_info' };
    }

    var _cacheKey = _getCacheKey(track);
    var _isFirst = false;
    if (_cacheKey) {
      var _cached = _lyricCache.get(_cacheKey);
      if (_cached && _cached.expireAt > Date.now()) {
        return _cached.result;
      }
      if (_inFlight.has(_cacheKey)) {
        var _waitStart = Date.now();
        while (_inFlight.has(_cacheKey) && Date.now() - _waitStart < 30000) {
          await new Promise(function(r) { setTimeout(r, 200); });
          var _c2 = _lyricCache.get(_cacheKey);
          if (_c2 && _c2.expireAt > Date.now()) {
            return _c2.result;
          }
        }
      } else {
        _inFlight.set(_cacheKey, true);
        _isFirst = true;
      }
    }

    try {
    try {
      var _cur = _unwrapTrack(await invokeFn('playback.getCurrentTrack'));
      if (_cur && _cur.path) {
        var _raw = String(_cur.path || '').replace(/^file:\/{1,3}/i, '');
        var _base = _raw.replace(/\|.*$/, '');
        var _isIso = /\.iso(\||$)/i.test(_raw) || /\.iso$/i.test(_base);
        var _isCue = !_isIso && (/\.cue$/i.test(_base) || /subsong:/i.test(_raw) || (_cur.subsong != null && _cur.subsong > 0));
        var _absBase = String(_cur.absolutePath || _base).replace(/^file:\/{1,3}/i, '').replace(/\|.*$/, '');
        var _dir = _absBase.replace(/[\\/][^\\/]+$/, '');

        if (_isIso) {
          try {
            var _xmlLyrics = await _fetchSacdXmlLyrics({ path: _cur.handle || _cur.fullPath || _cur.path, title: _cur.title }, invokeFn);
            if (_xmlLyrics && _xmlLyrics.length > 10 && !isCreditOnlyLyric(_xmlLyrics)) {
              return { success: true, lyrics: _xmlLyrics, source: 'sacd_xml', sourceLabel: 'SACD XML', score: 100, saved: true, hasTranslation: true };
            }
          } catch(e) {}
        }

        if (!_isCue && !_isIso) {
          try {
            var _emb = await invokeFn('lyrics.get', { format: 'lrc', source: 'embedded' });
            if (_emb && _emb.available && _emb.lyrics && _emb.lyrics.length > 10 && !isCreditOnlyLyric(_emb.lyrics)) {
              return { success: true, lyrics: _emb.lyrics, source: 'embedded', sourceLabel: T('内嵌歌词'), score: 100, saved: true, hasTranslation: true };
            }
          } catch(e) {}
        }

        var _lrcPath = null;
        if (_isCue) {
          var _tn = '';
          if (_cur.subsong != null) _tn = String(_cur.subsong);
          if (!_tn) {
            var _sm = /subsong:(\d+)/i.exec(_raw);
            if (_sm) _tn = _sm[1];
          }
          var _title = String(_cur.title || track.title || '').trim();
          if (_tn && _title) _lrcPath = _dir + '\\' + _safeLrcName(_tn.padStart(2, '0') + '. ' + _title) + '.lrc';
        } else {
          _lrcPath = _absBase.replace(/\.[^.]+$/, '.lrc');
        }
        if (_lrcPath) {
          var _exist = await invokeFn('file.exists', { path: _lrcPath }).catch(function() { return null; });
          if (_exist && _exist.exists) {
            var _readRes = await invokeFn('file.read', { path: _lrcPath }).catch(function() { return null; });
            if (_readRes && _readRes.content && _readRes.content.length > 10 && !isCreditOnlyLyric(_readRes.content)) {
              return { success: true, lyrics: _readRes.content, source: 'local', sourceLabel: T('本地歌词'), score: 100, saved: true, hasTranslation: true };
            }
          }
        }
      }
    } catch(e) {  }

    var searchTitle = cleanSearchTitle(track.title);

    var searchOneSource = async function(src) {
      var results = null;
      try {
        results = await src.search(invokeFn, searchTitle, track.artist, track.duration, track.album);
      } catch (e) {
        return [];
      }

      var wantTitleOnly = src.name === 'netease' ||
        ((src.name === 'kugou' || src.name === 'qqmusic') && (!results || !results.length));
      if (wantTitleOnly) {
        try {
          var resultsTitleOnly = await src.search(invokeFn, searchTitle, '', track.duration, track.album);
        if (resultsTitleOnly && resultsTitleOnly.length) {
          if (!results || !results.length) {
            results = resultsTitleOnly;
          } else {
            results = results.concat(resultsTitleOnly);
            var seenIds = {};
            var uniqueResults = [];
            for (var ui = 0; ui < results.length; ui++) {
              if (!seenIds[results[ui].id]) {
                seenIds[results[ui].id] = true;
                uniqueResults.push(results[ui]);
              }
            }
            results = uniqueResults;
          }
        }
        } catch (e) {
        }
      }

      if (!results || !results.length) {
        return [];
      }
      var out = [];
      for (var ri = 0; ri < results.length; ri++) {
        var r = results[ri];
        out.push({
          source: src,
          songId: r.id,
          title: r.title,
          artist: r.artist,
          duration: r.duration,
          score: calcMatchScore(track, r)
        });
      }
      return out;
    };

    var sourceOrder = buildSourceOrder(track);

    var isChineseSong = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test((track.title || '') + (track.artist || ''));

    var trySource = async function (src) {
      var cands = await searchOneSource(src);
      if (!cands || !cands.length) {  return { lrc: null, candidateCount: 0, passThreshold: false }; }
      cands.sort(function (a, b) { return b.score - a.score; });

      for (var ci = 0; ci < Math.min(5, cands.length); ci++) {
      }
      var effectiveThreshold = computeEffectiveThreshold(track, cands);
      if (cands[0].score < effectiveThreshold) {
        return { lrc: null, candidateCount: cands.length, passThreshold: false };
      }

      var tryList = [];
      for (var pi = 0; pi < cands.length; pi++) {
        if (cands[pi].score < effectiveThreshold) break;
        tryList.push(cands[pi]);
        if (tryList.length >= 3) break;
      }

      var _lrc = null, _hasTrans = false, _best = null, _firstWithLyric = null;
      var LYRIC_BATCH = 3;
      for (var bStart = 0; bStart < tryList.length && !_lrc; bStart += LYRIC_BATCH) {
        var batch = tryList.slice(bStart, bStart + LYRIC_BATCH);

        var fetched = await Promise.all(batch.map(function (cand) {
          return cand.source.getLyric(invokeFn, cand.songId).catch(function (e) {
            return null;
          });
        }));
        for (var fi = 0; fi < fetched.length; fi++) {
          var result = fetched[fi];
          if (!result) continue;
          var candidate = batch[fi];
          if (isChineseSong) {
            _lrc = result.text;
            _hasTrans = true;
            _best = candidate;

            break;
          }
          if (result.hasTranslation) {
            _lrc = result.text;
            _hasTrans = true;
            _best = candidate;

            break;
          } else if (!_firstWithLyric) {
            _firstWithLyric = { candidate: candidate, result: result };
          }
        }
      }
      if (!_lrc && _firstWithLyric) {
        _lrc = _firstWithLyric.result.text;
        _hasTrans = false;
        _best = _firstWithLyric.candidate;
      }
      if (!_lrc) {  return { lrc: null, candidateCount: cands.length, passThreshold: true }; }
      return { lrc: _lrc, hasTranslation: _hasTrans, best: _best, candidateCount: cands.length, passThreshold: true };
    };

    var lrc = null, hasTranslation = false, best = null;
    var sawCandidates = false, sawPassThreshold = false;
    for (var oi = 0; oi < sourceOrder.length; oi++) {
      var _src = sourceOrder[oi];

      var got = null;
      try { got = await trySource(_src); } catch (e) {  }
      if (!got) continue;
      if (got.candidateCount) sawCandidates = true;
      if (got.passThreshold) sawPassThreshold = true;
      if (got.lrc) { lrc = got.lrc; hasTranslation = got.hasTranslation; best = got.best; break; }
    }

    if (!lrc) {
      if (!sawCandidates) {
        return { success: false, reason: 'no_search_result' };
      }
      if (!sawPassThreshold) {
        return { success: false, reason: 'below_threshold' };
      }

      return { success: false, reason: 'no_lyric_content' };
    }

    if (isTraditionalText(track.title) || isTraditionalText(track.artist)) {
      lrc = toTraditional(lrc);
    }

    var saved = false;
    try {
      var absPath = track.absolutePath || track.path;
      var curTrackObj = null;
      if (!_isAbsoluteFsPath(absPath)) {
        try {
          curTrackObj = _unwrapTrack(await invokeFn('playback.getCurrentTrack'));
          if (curTrackObj && curTrackObj.absolutePath && _isAbsoluteFsPath(curTrackObj.absolutePath)) absPath = curTrackObj.absolutePath;
          else if (curTrackObj && curTrackObj.path && _isAbsoluteFsPath(curTrackObj.path)) absPath = curTrackObj.path;
        } catch(e) {}
      }

      if (!_isAbsoluteFsPath(absPath)) {
        try {
          var tpRes = await invokeFn('titleformat.eval', {
            path: String(track.handle || track.path || track.fullPath || absPath || ''), pattern: '%path%'
          });
          if (tpRes && tpRes.result && _isAbsoluteFsPath(String(tpRes.result))) absPath = String(tpRes.result);
        } catch(e) {}
      }
      var rawPath = String((curTrackObj && curTrackObj.path) || track.path || '').replace(/^file:\/{1,3}/i, '');
      var basePath = rawPath.replace(/\|.*$/, '');
      var absBase = String(absPath || '').replace(/^file:\/{1,3}/i, '').replace(/\|.*$/, '');
      var dir = absBase.replace(/[\\/][^\\/]+$/, '');

      var isIsoFile = /\.iso(\||$)/i.test(rawPath) || /\.iso$/i.test(basePath);

      var _trackSub = (track.subsong != null && track.subsong !== '') ? Number(track.subsong) : NaN;
      var _folderOnly = (CONFIG.saveMode !== 'embedded');
      if (_folderOnly && !isIsoFile) {
        // 默认：不写音频标签、不写音频旁的文件，统一落到下面的“配置文件夹中的 lyrics 文件夹”
      } else if (!isIsoFile && (/\.cue$/i.test(basePath) || /subsong:/i.test(rawPath) || (curTrackObj && curTrackObj.subsong != null && curTrackObj.subsong > 0) || _trackSub > 0)) {
        var tn = '';
        if (_trackSub > 0) tn = String(_trackSub);
        if (!tn) {
          var _subInTrack = /subsong:(\d+)/i.exec(String(track.handle || track.fullPath || track.id || ''));
          if (_subInTrack) tn = _subInTrack[1];
        }
        if (!tn && curTrackObj && curTrackObj.subsong != null) tn = String(curTrackObj.subsong);
        if (!tn) {
          var subMatch = /subsong:(\d+)/i.exec(rawPath);
          if (subMatch) tn = subMatch[1];
        }
        if (!tn && !curTrackObj) {
          try {
            curTrackObj = _unwrapTrack(await invokeFn('playback.getCurrentTrack'));
            if (curTrackObj && curTrackObj.subsong != null) tn = String(curTrackObj.subsong);
          } catch(e) {}
        }
        var tTitle = String(track.title || '').trim();
        if (tn && tTitle) {
          var tnPad = tn.padStart(2, '0');
          var lrcName = _safeLrcName(tnPad + '. ' + tTitle) + '.lrc';
          var lrcPath = dir + '\\' + lrcName;
          var w1 = await invokeFn('file.write', { path: lrcPath, content: lrc }).catch(function (e) {
            return { success: false, error: (e && e.message) || String(e) };
          });
          saved = !!(w1 && (w1.success || w1.ok));
          if (!saved) {
            var audioPath = basePath;
            if (!/subsong:/i.test(rawPath)) {
              var subNum = parseInt(tn, 10);
              if (!isNaN(subNum) && subNum > 0) audioPath += '|subsong:' + (subNum - 1);
            }
            if (/\.cue$/i.test(basePath)) {
              try {
                var cueRes = await invokeFn('file.read', { path: basePath }).catch(function () { return null; });
                if (cueRes && cueRes.content) {
                  var fm = /FILE\s+"([^"]+)"/i.exec(cueRes.content);
                  if (fm && fm[1] && fm[1].trim() && !/^(https?:|file:)/i.test(fm[1])) {
                    var audioFile = fm[1].replace(/^[\\/]+/, '');
                    var subSuffix = (/subsong:(\d+)/i.exec(audioPath) || [])[1];
                    audioPath = basePath.replace(/[^\\/]+$/, '') + audioFile + (subSuffix != null ? '|subsong:' + subSuffix : '');
                  }
                }
              } catch (e) {  }
            }
            var w2 = await invokeFn('lyrics.save', {
              path: audioPath,
              lyrics: lrc,
              format: 'lrc',
              target: ['file'],
              filename: lrcName
            }).catch(function () { return null; });
            saved = !!(w2 && w2.success);
            if (!saved) {
              var w3 = await _writeCfgLyrics(invokeFn, lrcName, lrc);
              saved = !!(w3 && w3.success);
            }
          }
        }
      } else if (/\.iso(\||$)/i.test(track.path || '')) {
        var isoXmlSaved = await _saveToSacdXml(track, lrc, invokeFn);
        saved = !!isoXmlSaved;
      } else {
        var saveRes = await invokeFn('lyrics.save', {
          path: track.path,
          lyrics: lrc,
          format: 'lrc',
          target: CONFIG.saveTarget,
          tagName: CONFIG.saveTag
        });
        saved = !!(saveRes && saveRes.success);
      }
      if (!saved) {
        try {
          var _cfgName = lrcName;
          if (!_cfgName) {
            var _cfgTitle = String(track.title || '').trim();
            var _cfgTn = (track.subsong != null && track.subsong !== '') ? String(track.subsong) : '';
            if (!_cfgTn) {
              var _cfgSm = /subsong:(\d+)/i.exec(String(track.handle || track.fullPath || track.id || track.path || ''));
              if (_cfgSm) _cfgTn = _cfgSm[1];
            }
            var _cfgBase = _cfgTn && _cfgTitle
              ? _cfgTn.padStart(2, '0') + '. ' + _cfgTitle
              : String(track.absolutePath || track.path || '').split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
            _cfgName = _safeLrcName(_cfgBase) + '.lrc';
          }
          var cfgRes = await _writeCfgLyrics(invokeFn, _cfgName, lrc);
          saved = !!(cfgRes && cfgRes.success);
        } catch (e) {  }
      }
    } catch (e) {
    }

    var _finalResult = {
      success: true,
      lyrics: lrc,
      source: best.source.name,
      sourceLabel: best.source.label,
      score: best.score,
      saved: saved,
      hasTranslation: hasTranslation
    };
    if (_cacheKey && _isFirst && _finalResult.success) {
      _lyricCache.set(_cacheKey, { result: _finalResult, expireAt: Date.now() + CACHE_TTL });
    }
    return _finalResult;
    } finally {
      if (_cacheKey && _isFirst) {
        _inFlight.delete(_cacheKey);
      }
    }
  }

  function setConfig(key, value) {
    if (CONFIG.hasOwnProperty(key)) {
      CONFIG[key] = value;
    }
  }
  function getConfig() {
    return Object.assign({}, CONFIG);
  }

  window.autoFetchLyrics = autoFetchLyrics;
  window.autoLyricsConfig = { set: setConfig, get: getConfig };
  window.autoLyricsCalcScore = calcMatchScore;
  window.autoLyricsIsCreditOnly = isCreditOnlyLyric;
  window.fetchSacdXmlLyrics = _fetchSacdXmlLyrics;
})();
