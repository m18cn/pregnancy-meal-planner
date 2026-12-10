/* ============================================================
 * 孕期每日备餐生成器 · 规则数据层
 * 说明：所有食材按"一份家常份量"记录热量与耗时，
 *       生成器据此组合三餐，不需要接任何后端。
 * ============================================================ */

/** 三个阶段的热量目标与提示语 */
const STAGES = {
  early: {
    key: 'early', name: '孕早期', weeks: '1–13 周', kcal: 1700,
    focus: '叶酸 + 少量多餐，先吃得下',
    tip: '孕吐期先吃干粮再喝水，别空腹超过 4 小时'
  },
  mid: {
    key: 'mid', name: '孕中期', weeks: '14–27 周', kcal: 2000,
    focus: '蛋白 + 钙 + 铁，把前三个月补回来',
    tip: '每天一杯奶、一个蛋、一掌心肉或鱼'
  },
  late: {
    key: 'late', name: '孕晚期', weeks: '28 周后', kcal: 2000,
    focus: '控糖控盐，长胎不长肉',
    tip: '汤少盐少喝，蔬菜多吃，主食别过量'
  }
};

/* ------------------------------------------------------------
 * 食材库
 * role: staple 主食 / protein 蛋白 / dairy 乳品 / veg 蔬菜 / fruit 水果 / snack 加餐
 * tags: egg 蛋 / meat 肉 / fish 鱼虾 / tofu 豆制品 / liver 肝脏
 *       green 绿叶菜 / tomato 番茄 / soup 可煮汤 / milk 奶 / yogurt 酸奶 / soy 豆浆
 * p: 一份的份量文案  kcal: 该份热量  t: 备餐分钟
 * ------------------------------------------------------------ */
const FOODS = [
  /* ---------- 主食 ---------- */
  { n: '米饭', p: '1 碗 150g', kcal: 200, t: 20, role: 'staple' },
  { n: '杂粮饭', p: '1 碗 150g', kcal: 210, t: 25, role: 'staple' },
  { n: '面条', p: '60g 干', kcal: 210, t: 8, role: 'staple' },
  { n: '荞麦面', p: '60g 干', kcal: 200, t: 8, role: 'staple' },
  { n: '馒头', p: '1 个', kcal: 220, t: 5, role: 'staple' },
  { n: '小米', p: '50g', kcal: 175, t: 20, role: 'staple', tags: ['porridge'] },
  { n: '燕麦', p: '40g', kcal: 150, t: 3, role: 'staple', tags: ['porridge'] },
  { n: '杂粮', p: '50g', kcal: 180, t: 25, role: 'staple', tags: ['porridge'] },
  { n: '红薯', p: '150g', kcal: 130, t: 15, role: 'staple' },
  { n: '玉米', p: '1 根', kcal: 110, t: 12, role: 'staple' },
  { n: '山药', p: '150g', kcal: 85, t: 15, role: 'staple' },
  { n: '全麦面包', p: '2 片', kcal: 160, t: 2, role: 'staple' },
  { n: '土豆', p: '150g', kcal: 115, t: 15, role: 'staple' },
  { n: '大米', p: '1 碗 150g', kcal: 200, t: 20, role: 'staple', alias: ['米'] },
  { n: '面粉', p: '60g', kcal: 210, t: 10, role: 'staple', alias: ['白面'] },
  { n: '糙米饭', p: '1 碗 150g', kcal: 210, t: 25, role: 'staple' },
  { n: '紫米饭', p: '1 碗 150g', kcal: 200, t: 25, role: 'staple' },
  { n: '藜麦饭', p: '1 碗 150g', kcal: 190, t: 20, role: 'staple' },
  { n: '米粉', p: '60g 干', kcal: 200, t: 6, role: 'staple', tags: ['noodle'] },
  { n: '河粉', p: '150g', kcal: 190, t: 6, role: 'staple', tags: ['noodle'], alias: ['粿条'] },
  { n: '意面', p: '60g 干', kcal: 210, t: 10, role: 'staple', tags: ['noodle'], alias: ['意大利面'] },
  { n: '年糕', p: '150g', kcal: 230, t: 10, role: 'staple' },
  { n: '吐司', p: '2 片', kcal: 150, t: 2, role: 'staple', tags: ['bread'], alias: ['面包片', '切片面包'] },
  { n: '贝果', p: '1 个', kcal: 240, t: 2, role: 'staple', tags: ['bread'] },
  { n: '肉包', p: '1 个', kcal: 200, t: 3, role: 'staple', tags: ['bun'], alias: ['包子'] },
  { n: '菜包', p: '1 个', kcal: 180, t: 3, role: 'staple', tags: ['bun'] },
  { n: '饺子', p: '10 个', kcal: 300, t: 12, role: 'staple', tags: ['dumpling'], alias: ['水饺', '煎饺'] },
  { n: '馄饨', p: '10 个', kcal: 220, t: 8, role: 'staple', tags: ['dumpling'], alias: ['云吞', '抄手'] },
  { n: '紫薯', p: '150g', kcal: 130, t: 15, role: 'staple' },
  { n: '芋头', p: '150g', kcal: 110, t: 15, role: 'staple' },

  /* ---------- 蛋白 ---------- */
  { n: '鸡蛋', p: '1 个', kcal: 78, t: 8, role: 'protein', tags: ['egg'], alias: ['蛋'] },
  { n: '豆腐', p: '150g', kcal: 120, t: 8, role: 'protein', tags: ['tofu'], alias: ['北豆腐', '老豆腐'] },
  { n: '鸡胸肉', p: '100g', kcal: 133, t: 15, role: 'protein', tags: ['meat', 'chicken'], alias: ['鸡胸'] },
  { n: '鸡腿', p: '1 只', kcal: 180, t: 30, role: 'protein', tags: ['meat', 'chicken'], alias: ['鸡腿肉'] },
  { n: '鸡肉', p: '100g', kcal: 165, t: 20, role: 'protein', tags: ['meat', 'chicken'], alias: ['鸡'] },
  { n: '牛肉', p: '80g', kcal: 170, t: 15, role: 'protein', tags: ['meat', 'beef'], alias: ['牛腩', '牛里脊'] },
  { n: '猪瘦肉', p: '80g', kcal: 150, t: 15, role: 'protein', tags: ['meat'], alias: ['猪肉', '里脊'] },
  { n: '虾仁', p: '100g', kcal: 90, t: 8, role: 'protein', tags: ['fish', 'shrimp'], alias: ['虾'] },
  { n: '鲈鱼', p: '120g', kcal: 130, t: 12, role: 'protein', tags: ['fish'], alias: ['鱼'] },
  { n: '鳕鱼', p: '120g', kcal: 100, t: 12, role: 'protein', tags: ['fish'], alias: ['银鳕鱼'] },
  { n: '三文鱼', p: '90g', kcal: 180, t: 12, role: 'protein', tags: ['fish'], alias: ['鲑鱼'] },
  { n: '鲳鱼', p: '120g', kcal: 150, t: 12, role: 'protein', tags: ['fish'] },
  { n: '排骨', p: '100g', kcal: 250, t: 40, role: 'protein', tags: ['meat', 'pork'] },
  { n: '猪肝', p: '50g', kcal: 65, t: 10, role: 'protein', tags: ['meat', 'liver'], limit: '每周不超过 1 次' },
  { n: '鸡翅', p: '2 个', kcal: 220, t: 20, role: 'protein', tags: ['meat', 'chicken'], alias: ['鸡中翅'] },
  { n: '鸭腿', p: '1 只', kcal: 190, t: 35, role: 'protein', tags: ['meat'], alias: ['鸭肉'] },
  { n: '羊肉', p: '80g', kcal: 170, t: 20, role: 'protein', tags: ['meat'], alias: ['羊腿肉'] },
  { n: '蛤蜊', p: '150g', kcal: 80, t: 10, role: 'protein', tags: ['fish', 'shell'], alias: ['花蛤', '蚬子'] },
  { n: '鱿鱼', p: '100g', kcal: 85, t: 10, role: 'protein', tags: ['fish', 'shell'] },
  { n: '带鱼', p: '120g', kcal: 150, t: 15, role: 'protein', tags: ['fish'] },
  { n: '黄鱼', p: '120g', kcal: 120, t: 15, role: 'protein', tags: ['fish'], alias: ['黄花鱼'] },
  { n: '龙利鱼', p: '120g', kcal: 90, t: 10, role: 'protein', tags: ['fish'], alias: ['巴沙鱼'] },
  { n: '豆干', p: '100g', kcal: 140, t: 5, role: 'protein', tags: ['tofu'], alias: ['香干', '豆腐干'] },
  { n: '腐竹', p: '50g 干', kcal: 230, t: 15, role: 'protein', tags: ['tofu'], alias: ['豆筋'] },
  { n: '毛豆', p: '100g', kcal: 130, t: 10, role: 'protein', tags: ['tofu', 'bean'] },

  /* ---------- 乳品 ---------- */
  { n: '牛奶', p: '250ml', kcal: 160, t: 2, role: 'dairy', tags: ['milk'], alias: ['纯牛奶', '鲜奶'] },
  { n: '无糖酸奶', p: '150g', kcal: 100, t: 0, role: 'dairy', tags: ['yogurt'], alias: ['酸奶'] },
  { n: '豆浆', p: '250ml', kcal: 90, t: 5, role: 'dairy', tags: ['soy'] },
  { n: '奶酪', p: '1 片', kcal: 70, t: 0, role: 'dairy', tags: ['milk'], alias: ['芝士'] },

  /* ---------- 蔬菜 ---------- */
  { n: '菠菜', p: '150g', kcal: 35, t: 5, role: 'veg', tags: ['green'], alias: ['菠菜叶'] },
  { n: '油麦菜', p: '150g', kcal: 25, t: 5, role: 'veg', tags: ['green'] },
  { n: '西兰花', p: '150g', kcal: 50, t: 8, role: 'veg', tags: ['green'], alias: ['花菜', '西蓝花'] },
  { n: '生菜', p: '100g', kcal: 15, t: 3, role: 'veg', tags: ['green'] },
  { n: '芹菜', p: '150g', kcal: 25, t: 6, role: 'veg', tags: ['green'] },
  { n: '青菜', p: '150g', kcal: 25, t: 5, role: 'veg', tags: ['green'], alias: ['小青菜', '小白菜'] },
  { n: '番茄', p: '1 个', kcal: 25, t: 3, role: 'veg', tags: ['tomato'], alias: ['西红柿'] },
  { n: '黄瓜', p: '100g', kcal: 15, t: 3, role: 'veg', tags: ['cucumber'] },
  { n: '胡萝卜', p: '100g', kcal: 40, t: 6, role: 'veg' },
  { n: '南瓜', p: '200g', kcal: 50, t: 15, role: 'veg' },
  { n: '冬瓜', p: '200g', kcal: 25, t: 10, role: 'veg', tags: ['soup'] },
  { n: '菌菇', p: '100g', kcal: 30, t: 5, role: 'veg', tags: ['soup'], alias: ['香菇', '蘑菇', '金针菇'] },
  { n: '彩椒', p: '100g', kcal: 30, t: 5, role: 'veg', alias: ['青椒', '甜椒', '柿子椒'] },
  { n: '海带', p: '50g', kcal: 20, t: 5, role: 'veg', tags: ['soup'] },
  { n: '紫菜', p: '5g', kcal: 10, t: 1, role: 'veg', tags: ['soup'] },
  { n: '茄子', p: '150g', kcal: 35, t: 8, role: 'veg', tags: ['stir', 'braise'], alias: ['长茄'] },
  { n: '豆角', p: '150g', kcal: 45, t: 10, role: 'veg', tags: ['stir'], alias: ['四季豆', '豇豆'], note: '必须彻底炒熟' },
  { n: '莲藕', p: '150g', kcal: 90, t: 10, role: 'veg', tags: ['stir', 'soup'], alias: ['藕'] },
  { n: '白萝卜', p: '150g', kcal: 30, t: 10, role: 'veg', tags: ['soup', 'braise'] },
  { n: '娃娃菜', p: '150g', kcal: 20, t: 5, role: 'veg', tags: ['green', 'stir'] },
  { n: '包菜', p: '150g', kcal: 35, t: 6, role: 'veg', tags: ['green'], alias: ['卷心菜', '圆白菜'] },
  { n: '洋葱', p: '100g', kcal: 40, t: 5, role: 'veg', tags: ['stir'], alias: ['圆葱'] },
  { n: '蒜苔', p: '100g', kcal: 40, t: 6, role: 'veg', tags: ['stir'], alias: ['蒜薹'] },
  { n: '豆芽', p: '100g', kcal: 20, t: 5, role: 'veg', tags: ['stir'], note: '必须炒熟' },
  { n: '木耳', p: '50g 泡发', kcal: 15, t: 5, role: 'veg', tags: ['stir'] },
  { n: '杏鲍菇', p: '100g', kcal: 35, t: 6, role: 'veg', tags: ['soup', 'stir'], alias: ['鸡腿菇'] },
  { n: '西葫芦', p: '150g', kcal: 30, t: 6, role: 'veg', tags: ['stir'], alias: ['角瓜'] },
  { n: '丝瓜', p: '150g', kcal: 30, t: 7, role: 'veg', tags: ['soup'] },
  { n: '莴笋', p: '150g', kcal: 25, t: 6, role: 'veg', tags: ['stir'], alias: ['青笋'] },
  { n: '芦笋', p: '100g', kcal: 30, t: 5, role: 'veg', tags: ['green', 'stir'] },
  { n: '豌豆', p: '80g', kcal: 70, t: 8, role: 'veg', tags: ['stir'], alias: ['青豆'] },
  { n: '菜花', p: '150g', kcal: 40, t: 8, role: 'veg', tags: ['stir'] },
  { n: '苦瓜', p: '100g', kcal: 20, t: 6, role: 'veg', tags: ['stir'], limit: '性寒，孕早期和胃寒时少量' },

  /* ---------- 水果 ---------- */
  { n: '苹果', p: '1 个', kcal: 90, t: 0, role: 'fruit' },
  { n: '香蕉', p: '1 根', kcal: 90, t: 0, role: 'fruit' },
  { n: '蓝莓', p: '80g', kcal: 45, t: 0, role: 'fruit' },
  { n: '橙子', p: '1 个', kcal: 60, t: 0, role: 'fruit', alias: ['橙'] },
  { n: '柚子', p: '200g', kcal: 80, t: 0, role: 'fruit' },
  { n: '草莓', p: '100g', kcal: 32, t: 0, role: 'fruit' },
  { n: '猕猴桃', p: '1 个', kcal: 45, t: 0, role: 'fruit', alias: ['奇异果'] },
  { n: '葡萄', p: '100g', kcal: 70, t: 0, role: 'fruit', alias: ['提子'] },
  { n: '梨', p: '1 个', kcal: 90, t: 0, role: 'fruit', alias: ['雪梨', '香梨'] },
  { n: '桃', p: '1 个', kcal: 60, t: 0, role: 'fruit', alias: ['水蜜桃'] },
  { n: '火龙果', p: '150g', kcal: 80, t: 0, role: 'fruit' },
  { n: '樱桃', p: '100g', kcal: 60, t: 0, role: 'fruit', alias: ['车厘子'] },
  { n: '西梅', p: '3 个', kcal: 60, t: 0, role: 'fruit', note: '通便，别一次吃太多' },
  { n: '芒果', p: '100g', kcal: 60, t: 0, role: 'fruit', limit: '易过敏，第一次少量' },
  { n: '西瓜', p: '200g', kcal: 60, t: 0, role: 'fruit', limit: '糖高，血糖偏高时少量' },

  /* ---------- 加餐 ---------- */
  { n: '核桃', p: '2 个', kcal: 120, t: 0, role: 'snack', alias: ['坚果', '杏仁', '腰果'] },
  { n: '苏打饼干', p: '3 片', kcal: 90, t: 0, role: 'snack', alias: ['饼干'] },
  { n: '全麦饼干', p: '3 片', kcal: 100, t: 0, role: 'snack', alias: ['粗粮饼干'] },
  { n: '海苔', p: '2 片', kcal: 20, t: 0, role: 'snack', note: '选低盐款' }
];

/* ------------------------------------------------------------
 * 结构化菜谱库（50 道）
 * 字段对应：
 *   name 菜名 / slots 适用餐次 / core 所需核心食材
 *   category 分类（主食 / 优质蛋白 / 绿叶菜 / 根茎类 / 水果奶制品）
 *   kcal 估算热量 / avoid 孕期阶段禁忌（early/mid/late）
 *   steps 3 步极简做法
 * ------------------------------------------------------------ */
const DISH_LIB = [
  /* ---------- 早餐：主食 + 蛋/奶 的完整组合 ---------- */
  { name: '番茄鸡蛋面', slots: ['早餐'], category: '主食', core: ['面条', '鸡蛋', '番茄'], kcal: 345, avoid: [], steps: ['番茄切块炒出汁，加水煮开', '下面条煮 3 分钟', '淋蛋液，凝固后少盐出锅'] },
  { name: '小米粥配水煮蛋', slots: ['早餐'], category: '主食', core: ['小米', '鸡蛋'], kcal: 258, avoid: [], steps: ['小米洗净，加水煮 20 分钟', '鸡蛋冷水下锅，水开后煮 8 分钟', '粥盛出配蛋，小菜少盐'] },
  { name: '全麦面包煎蛋配牛奶', slots: ['早餐'], category: '主食', core: ['全麦面包', '鸡蛋', '牛奶'], kcal: 420, avoid: [], steps: ['面包烤热，鸡蛋煎到全熟', '面包夹蛋，可加一片生菜', '牛奶温热到 40℃ 一起喝'] },
  { name: '蛋炒饭', slots: ['早餐'], category: '主食', core: ['米饭', '鸡蛋'], kcal: 340, avoid: [], steps: ['隔夜饭打散，鸡蛋炒散', '下饭翻炒 2 分钟', '少盐、撒葱花出锅'] },
  { name: '煎饺配豆浆', slots: ['早餐'], category: '主食', core: ['饺子', '豆浆'], kcal: 420, avoid: [], steps: ['平底锅少油，饺子煎到底部金黄', '加少量水焖 3 分钟，确保馅熟', '豆浆加热到温热一起喝'] },
  { name: '蒸红薯配水煮蛋牛奶', slots: ['早餐'], category: '主食', core: ['红薯', '鸡蛋', '牛奶'], kcal: 370, avoid: [], steps: ['红薯洗净上锅蒸 15 分钟', '鸡蛋冷水下锅煮 8 分钟', '牛奶温热，三样一起吃'] },
  { name: '燕麦牛奶水果碗', slots: ['早餐'], category: '主食', core: ['燕麦', '牛奶', '苹果'], kcal: 400, avoid: [], steps: ['燕麦加牛奶煮 3 分钟', '苹果切块放进去', '温热吃，别冰镇'] },
  { name: '小馄饨配卤蛋', slots: ['早餐'], category: '主食', core: ['馄饨', '鸡蛋'], kcal: 300, avoid: [], steps: ['水开下馄饨，浮起后再煮 2 分钟', '卤蛋切半放碗里', '汤里少盐、撒葱花'] },

  /* ---------- 主食（午餐 / 晚餐） ---------- */
  { name: '米饭', slots: ['午餐', '晚餐'], category: '主食', core: ['米饭'], kcal: 200, avoid: [], steps: ['大米淘洗后浸泡 20 分钟', '按 1:1.2 加水煮饭', '煮好焖 10 分钟再盛'] },
  { name: '蒸红薯', slots: ['午餐', '晚餐'], category: '主食', core: ['红薯'], kcal: 130, avoid: [], steps: ['红薯洗净不去皮', '上锅蒸 15 分钟', '筷子能扎透即可'] },
  { name: '全麦面包', slots: ['午餐', '晚餐'], category: '主食', core: ['全麦面包'], kcal: 160, avoid: [], steps: ['面包片烤热', '可抹少量无糖酸奶', '配菜一起吃'] },

  /* ---------- 荤菜：优质蛋白 ---------- */
  { name: '番茄炒蛋', slots: ['午餐', '晚餐'], category: '优质蛋白', core: ['鸡蛋', '番茄'], kcal: 195, avoid: [], steps: ['番茄切块炒出汁', '倒入蛋液推散', '凝固后翻匀，少盐出锅'] },
  { name: '青椒肉丝', slots: ['午餐', '晚餐'], category: '优质蛋白', core: ['猪瘦肉', '彩椒'], kcal: 250, avoid: [], steps: ['肉丝用生抽和淀粉抓匀', '滑炒变色盛出', '下彩椒丝和肉丝大火翻匀'] },
  { name: '蒜苔炒肉', slots: ['午餐', '晚餐'], category: '优质蛋白', core: ['猪瘦肉', '蒜苔'], kcal: 260, avoid: [], steps: ['肉丝滑炒变色', '下蒜苔段翻炒 3 分钟', '少盐出锅'] },
  { name: '土豆炖牛肉', slots: ['午餐', '晚餐'], category: '优质蛋白', core: ['牛肉', '土豆'], kcal: 365, avoid: [], steps: ['牛肉焯水后煸炒', '加土豆块和热水没过', '小火炖 40 分钟收汁'] },
  { name: '番茄炖牛肉', slots: ['午餐', '晚餐'], category: '优质蛋白', core: ['牛肉', '番茄'], kcal: 275, avoid: [], steps: ['牛肉焯水后与番茄同炒', '加热水小火炖 40 分钟', '收汁后少盐'] },
  { name: '黑椒牛柳', slots: ['午餐', '晚餐'], category: '优质蛋白', core: ['牛肉', '洋葱'], kcal: 270, avoid: [], steps: ['牛肉切条用黑胡椒抓匀', '大火快炒变色', '下洋葱翻匀，再撒黑胡椒'] },
  { name: '红烧鸡翅', slots: ['午餐', '晚餐'], category: '优质蛋白', core: ['鸡翅'], kcal: 310, avoid: [], steps: ['鸡翅两面煎黄', '加葱姜和少量生抽，倒热水', '焖 15 分钟收汁'] },
  { name: '香菇滑鸡', slots: ['午餐', '晚餐'], category: '优质蛋白', core: ['鸡腿', '菌菇'], kcal: 280, avoid: [], steps: ['鸡腿切块用生抽和淀粉抓匀', '铺上菌菇', '上锅蒸 15 分钟'] },
  { name: '咖喱鸡腿', slots: ['午餐', '晚餐'], category: '优质蛋白', core: ['鸡腿', '洋葱'], kcal: 300, avoid: [], steps: ['鸡腿煎香，下洋葱炒软', '加水和一小块咖喱', '煮 15 分钟收浓'] },
  { name: '香煎鸡胸肉', slots: ['午餐', '晚餐'], category: '优质蛋白', core: ['鸡胸肉'], kcal: 230, avoid: [], steps: ['鸡胸拍松，用盐和黑胡椒腌 10 分钟', '少油中小火煎', '两面金黄、中心全熟即可'] },
  { name: '清蒸鲈鱼', slots: ['午餐', '晚餐'], category: '优质蛋白', core: ['鲈鱼'], kcal: 145, avoid: [], steps: ['鱼处理干净，鱼身铺姜丝', '水开后蒸 8 分钟', '倒掉腥水，淋少量生抽'] },
  { name: '红烧带鱼', slots: ['午餐', '晚餐'], category: '优质蛋白', core: ['带鱼'], kcal: 240, avoid: [], steps: ['带鱼段煎至两面金黄', '加葱姜和少量生抽，倒热水', '焖 10 分钟收汁'] },
  { name: '白灼虾', slots: ['午餐', '晚餐'], category: '优质蛋白', core: ['虾仁'], kcal: 100, avoid: [], steps: ['水开下姜片和虾', '煮 2 分钟到全熟', '捞出蘸少量生抽'] },
  { name: '西兰花炒虾仁', slots: ['午餐', '晚餐'], category: '优质蛋白', core: ['虾仁', '西兰花'], kcal: 200, avoid: [], steps: ['西兰花焯 1 分钟', '虾仁滑炒变色', '下西兰花大火翻匀，少盐'] },
  { name: '麻婆豆腐', slots: ['午餐', '晚餐'], category: '优质蛋白', core: ['豆腐'], kcal: 200, avoid: [], steps: ['豆瓣酱炒香，加少量水', '下豆腐块煮 5 分钟', '勾薄芡，辣度按口味调'] },
  { name: '番茄烧豆腐', slots: ['午餐', '晚餐'], category: '优质蛋白', core: ['豆腐', '番茄'], kcal: 205, avoid: [], steps: ['番茄炒出汁', '下豆腐块焖 5 分钟', '收汁后少盐'] },
  { name: '菠菜炒猪肝', slots: ['午餐', '晚餐'], category: '优质蛋白', core: ['猪肝', '菠菜'], kcal: 180, avoid: [], steps: ['猪肝切片泡水去血水', '滑炒到完全变色', '下菠菜翻匀，全熟出锅'] },
  { name: '糖醋排骨', slots: ['午餐', '晚餐'], category: '优质蛋白', core: ['排骨'], kcal: 350, avoid: ['early'], steps: ['排骨焯水后煎至微黄', '用醋和少量糖调汁', '翻匀收汁，糖只放半勺'] },
  { name: '香煎三文鱼', slots: ['午餐', '晚餐'], category: '优质蛋白', core: ['三文鱼'], kcal: 230, avoid: [], steps: ['鱼擦干，抹少量盐和黑胡椒', '少油中小火煎', '两面金黄、中心全熟'] },
  { name: '蒜蓉花蛤', slots: ['午餐', '晚餐'], category: '优质蛋白', core: ['蛤蜊'], kcal: 130, avoid: [], steps: ['蛤蜊吐沙洗净', '热锅下蒜末爆香', '倒入蛤蜊炒到全部开口'] },
  { name: '孜然羊肉', slots: ['午餐', '晚餐'], category: '优质蛋白', core: ['羊肉'], kcal: 250, avoid: [], steps: ['羊肉片大火快炒变色', '撒孜然和少量盐', '翻匀出锅，肉要全熟'] },

  /* ---------- 蔬菜 ---------- */
  { name: '蒜蓉菠菜', slots: ['午餐', '晚餐'], category: '绿叶菜', core: ['菠菜'], kcal: 90, avoid: [], steps: ['菠菜焯 30 秒捞出', '热锅下蒜末爆香', '回锅翻炒 1 分钟，少盐'] },
  { name: '蚝油生菜', slots: ['午餐', '晚餐'], category: '绿叶菜', core: ['生菜'], kcal: 65, avoid: [], steps: ['生菜洗净掰大片', '大火快炒 1 分钟', '出锅前半勺蚝油翻匀'] },
  { name: '清炒芦笋', slots: ['午餐', '晚餐'], category: '绿叶菜', core: ['芦笋'], kcal: 85, avoid: [], steps: ['芦笋去老根切段', '焯 1 分钟', '大火快炒，少盐出锅'] },
  { name: '清炒油麦菜', slots: ['午餐', '晚餐'], category: '绿叶菜', core: ['油麦菜'], kcal: 80, avoid: [], steps: ['油麦菜洗净切段', '大火快炒 2 分钟', '少油少盐，别炒久'] },
  { name: '蒜蓉西兰花', slots: ['午餐', '晚餐'], category: '绿叶菜', core: ['西兰花'], kcal: 105, avoid: [], steps: ['西兰花掰小朵焯 1 分钟', '热锅下蒜末爆香', '回锅翻炒 1 分钟'] },
  { name: '清炒青菜', slots: ['午餐', '晚餐'], category: '绿叶菜', core: ['青菜'], kcal: 80, avoid: [], steps: ['青菜洗净沥干', '大火快炒 2 分钟', '少盐出锅'] },
  { name: '手撕包菜', slots: ['午餐', '晚餐'], category: '绿叶菜', core: ['包菜'], kcal: 90, avoid: [], steps: ['包菜手撕成片', '热锅少油大火快炒', '加少量醋和盐翻匀'] },
  { name: '蒜蓉娃娃菜', slots: ['午餐', '晚餐'], category: '绿叶菜', core: ['娃娃菜'], kcal: 75, avoid: [], steps: ['娃娃菜纵向切条', '焯 1 分钟摆盘', '淋蒜末热油和少量生抽'] },
  { name: '红烧茄子', slots: ['午餐', '晚餐'], category: '根茎类', core: ['茄子'], kcal: 115, avoid: [], steps: ['茄子切滚刀块煎软', '加蒜末和少量生抽', '焖 5 分钟收汁'] },
  { name: '干煸豆角', slots: ['午餐', '晚餐'], category: '根茎类', core: ['豆角'], kcal: 115, avoid: [], steps: ['豆角掰段煸到表皮起皱', '加蒜末和少量生抽', '炒匀，务必彻底熟透'] },
  { name: '醋溜土豆丝', slots: ['午餐', '晚餐'], category: '根茎类', core: ['土豆'], kcal: 175, avoid: [], steps: ['土豆切细丝泡水去淀粉', '大火快炒 2 分钟', '出锅前淋醋、少盐'] },
  { name: '清炒西葫芦', slots: ['午餐', '晚餐'], category: '根茎类', core: ['西葫芦'], kcal: 85, avoid: [], steps: ['西葫芦切片', '大火快炒 2 分钟', '少盐出锅'] },
  { name: '蒸南瓜', slots: ['午餐', '晚餐'], category: '根茎类', core: ['南瓜'], kcal: 50, avoid: [], steps: ['南瓜去皮切块', '上锅蒸 15 分钟', '蒸透即可，不加糖'] },
  { name: '清炒藕片', slots: ['午餐', '晚餐'], category: '根茎类', core: ['莲藕'], kcal: 140, avoid: [], steps: ['藕切薄片焯 1 分钟', '热锅少油快炒', '少盐出锅'] },

  /* ---------- 水果奶制品（加餐） ---------- */
  { name: '苹果', slots: ['加餐'], category: '水果奶制品', core: ['苹果'], kcal: 90, avoid: [], steps: ['洗净带皮吃', '两餐之间吃', '一次一个即可'] },
  { name: '无糖酸奶', slots: ['加餐'], category: '水果奶制品', core: ['无糖酸奶'], kcal: 100, avoid: [], steps: ['从冰箱取出回温 5 分钟', '看配料表确认无糖', '一次一杯'] },
  { name: '温牛奶', slots: ['加餐'], category: '水果奶制品', core: ['牛奶'], kcal: 160, avoid: [], steps: ['牛奶加热到 40℃ 左右', '小口慢喝', '别空腹喝凉的'] },
  { name: '核桃', slots: ['加餐'], category: '水果奶制品', core: ['核桃'], kcal: 120, avoid: [], steps: ['取两三个原味核桃', '剥壳即食', '一次一小把，别过量'] }
];

/* ------------------------------------------------------------
 * 真实菜谱库：按主料食材收录家常菜
 * need: 这道菜必须用到的其他食材（都命中才会被选中）
 * oil: 该菜用油热量  flavor: 口味标签  how: 真实做法
 * 全部为大众公认的家常菜，不做「食材名 + 做法」的机械拼接
 * ------------------------------------------------------------ */
const PROTEIN_BOOK = {
  '鸡蛋': [
    { n: '番茄炒蛋', need: ['番茄'], oil: 90, flavor: '酸甜', how: '番茄切块炒出汁，倒入蛋液推散，凝固后翻匀，少盐。' },
    { n: '洋葱炒蛋', need: ['洋葱'], oil: 80, flavor: '咸香', how: '洋葱炒软出甜味，倒入蛋液翻炒到凝固。' },
    { n: '黄瓜炒蛋', need: ['黄瓜'], oil: 70, flavor: '清爽', how: '黄瓜切片先炒半分钟，倒入蛋液翻炒到凝固，少盐。' },
    { n: '西葫芦炒蛋', need: ['西葫芦'], oil: 70, flavor: '清爽', how: '西葫芦切片炒软，倒入蛋液翻炒到凝固。' },
    { n: '蒸蛋羹', need: [], oil: 15, flavor: '清淡', how: '蛋液加 1.5 倍温水打匀过筛，中小火蒸 10 分钟，淋少量生抽。' },
    { n: '香煎荷包蛋', need: [], oil: 40, flavor: '焦香', how: '少油小火，两面煎到全熟。' }
  ],
  '豆腐': [
    { n: '番茄烧豆腐', need: ['番茄'], oil: 60, flavor: '酸甜', how: '番茄炒出汁，下豆腐块焖 5 分钟，收汁后少盐。' },
    { n: '家常豆腐', need: ['彩椒'], oil: 70, flavor: '家常', how: '豆腐切片煎至微黄，下彩椒和少量生抽翻炒 2 分钟。' },
    { n: '麻婆豆腐', need: [], oil: 80, flavor: '微辣', how: '豆瓣酱炒香，下豆腐和少量水煮 5 分钟，勾薄芡，辣度自己调。' },
    { n: '凉拌豆腐', need: [], oil: 20, flavor: '爽口', how: '豆腐切块焯一下放凉，加蒜末、醋和几滴香油拌匀。' },
    { n: '娃娃菜炖豆腐', need: ['娃娃菜'], oil: 40, flavor: '清鲜', how: '娃娃菜炒软加水煮开，下豆腐炖 8 分钟，少盐。' },
    { n: '香菇烧豆腐', need: ['菌菇'], oil: 60, flavor: '鲜香', how: '菌菇炒香，下豆腐和少量生抽焖 6 分钟。' }
  ],
  '鸡胸肉': [
    { n: '彩椒鸡丁', need: ['彩椒'], oil: 60, flavor: '咸鲜', how: '鸡胸切丁用少量淀粉抓匀滑炒，下彩椒丁大火翻匀。' },
    { n: '黑椒鸡柳', need: ['洋葱'], oil: 60, flavor: '微辣', how: '鸡胸切条用黑胡椒抓匀，与洋葱一起快炒 3 分钟。' },
    { n: '咖喱鸡丁', need: ['洋葱'], oil: 70, flavor: '咖喱', how: '鸡丁和洋葱煸炒，加水和一小块咖喱煮 10 分钟。' },
    { n: '西葫芦炒鸡丁', need: ['西葫芦'], oil: 60, flavor: '清爽', how: '鸡丁滑炒变色，下西葫芦丁翻炒 2 分钟。' },
    { n: '香煎鸡胸肉', need: [], oil: 50, flavor: '焦香', how: '鸡胸拍松，用盐和黑胡椒腌 10 分钟，少油两面煎熟。' }
  ],
  '鸡腿': [
    { n: '红烧鸡腿', need: [], oil: 90, flavor: '酱香', how: '鸡腿煎至微黄，加葱姜和少量生抽，倒热水焖 20 分钟收汁。' },
    { n: '土豆炖鸡腿', need: ['土豆'], oil: 80, flavor: '家常', how: '鸡腿煸炒后加土豆块和热水，小火炖 20 分钟。' },
    { n: '咖喱鸡腿', need: ['洋葱'], oil: 80, flavor: '咖喱', how: '鸡腿煎香，加洋葱和咖喱块，倒水煮 15 分钟。' },
    { n: '香菇滑鸡', need: ['菌菇'], oil: 70, flavor: '鲜香', how: '鸡腿切块用生抽和淀粉抓匀，与菌菇一起蒸 15 分钟。' },
    { n: '香煎鸡腿', need: [], oil: 50, flavor: '焦香', how: '鸡腿去骨拍平，少油两面煎到全熟。' }
  ],
  '鸡肉': [
    { n: '土豆炖鸡块', need: ['土豆'], oil: 80, flavor: '家常', how: '鸡块焯水后煸炒，加土豆和热水炖 25 分钟。' },
    { n: '香菇滑鸡', need: ['菌菇'], oil: 70, flavor: '鲜香', how: '鸡块用生抽和淀粉抓匀，与菌菇一起蒸 15 分钟。' },
    { n: '咖喱鸡', need: ['洋葱'], oil: 80, flavor: '咖喱', how: '鸡块和洋葱煸炒，加咖喱块和水煮 15 分钟。' },
    { n: '白萝卜炖鸡', need: ['白萝卜'], oil: 70, flavor: '清鲜', how: '鸡块焯水后加萝卜块和热水，小火炖 25 分钟。' },
    { n: '红烧鸡块', need: [], oil: 90, flavor: '酱香', how: '鸡块焯水后煸炒，加葱姜和少量生抽，倒热水焖 25 分钟收汁。' }
  ],
  '鸡翅': [
    { n: '红烧鸡翅', need: [], oil: 90, flavor: '酱香', how: '鸡翅两面煎黄，加葱姜和少量生抽，倒热水焖 15 分钟收汁。' },
    { n: '蒜香鸡翅', need: [], oil: 70, flavor: '蒜香', how: '鸡翅用蒜末和少量生抽腌 20 分钟，少油煎熟。' },
    { n: '土豆炖鸡翅', need: ['土豆'], oil: 80, flavor: '家常', how: '鸡翅煎黄后加土豆块和热水，小火炖 20 分钟。' }
  ],
  '鸭腿': [
    { n: '红烧鸭腿', need: [], oil: 90, flavor: '酱香', how: '鸭腿煎出油，加葱姜和少量生抽，倒热水焖 30 分钟收汁。' },
    { n: '土豆炖鸭腿', need: ['土豆'], oil: 80, flavor: '家常', how: '鸭腿煸炒后加土豆块和热水，小火炖 30 分钟。' },
    { n: '白萝卜炖鸭', need: ['白萝卜'], oil: 70, flavor: '清鲜', how: '鸭腿焯水后加萝卜块和热水，小火炖 30 分钟。' }
  ],
  '牛肉': [
    { n: '黑椒牛柳', need: ['洋葱'], oil: 60, flavor: '微辣', how: '牛肉切条用黑胡椒抓匀，与洋葱大火快炒 3 分钟。' },
    { n: '番茄炖牛肉', need: ['番茄'], oil: 80, flavor: '酸甜', how: '牛肉焯水后与番茄一起炖 40 分钟，收汁少盐。' },
    { n: '土豆炖牛肉', need: ['土豆'], oil: 80, flavor: '家常', how: '牛肉焯水后加土豆和热水，小火炖 40 分钟。' },
    { n: '洋葱炒牛肉', need: ['洋葱'], oil: 70, flavor: '咸鲜', how: '牛肉片滑炒变色，下洋葱大火翻匀。' },
    { n: '白萝卜炖牛肉', need: ['白萝卜'], oil: 70, flavor: '清鲜', how: '牛肉焯水后加萝卜块和热水，小火炖 40 分钟。' },
    { n: '孜然牛肉', need: [], oil: 80, flavor: '孜然', how: '牛肉片大火快炒，出锅前撒孜然和少量盐。' }
  ],
  '猪瘦肉': [
    { n: '青椒肉丝', need: ['彩椒'], oil: 70, flavor: '咸鲜', how: '肉丝用生抽和淀粉抓匀滑炒，下彩椒丝大火翻匀。' },
    { n: '蒜苔炒肉', need: ['蒜苔'], oil: 70, flavor: '咸鲜', how: '肉丝滑炒变色，下蒜苔段翻炒 3 分钟。' },
    { n: '木耳炒肉', need: ['木耳'], oil: 70, flavor: '咸鲜', how: '肉片滑炒变色，下泡发木耳翻炒 2 分钟。' },
    { n: '豆角炒肉', need: ['豆角'], oil: 70, flavor: '家常', how: '豆角先煸到变色，下肉片炒匀，务必彻底熟透。' },
    { n: '胡萝卜炒肉', need: ['胡萝卜'], oil: 70, flavor: '家常', how: '胡萝卜片炒软，下肉片翻炒 3 分钟。' },
    { n: '洋葱炒肉', need: ['洋葱'], oil: 70, flavor: '咸香', how: '肉片滑炒变色，下洋葱大火翻匀。' },
    { n: '糖醋里脊', need: [], oil: 100, flavor: '酸甜', how: '里脊切条挂薄糊炸至金黄，用醋和少量糖调汁翻匀。' }
  ],
  '排骨': [
    { n: '红烧排骨', need: [], oil: 100, flavor: '酱香', how: '排骨焯水后煎香，加葱姜和少量生抽，倒热水焖 40 分钟收汁。' },
    { n: '糖醋排骨', need: [], oil: 100, flavor: '酸甜', how: '排骨焯水后煎至微黄，用醋和少量糖调汁翻匀收汁。' },
    { n: '冬瓜排骨汤', need: ['冬瓜'], oil: 40, flavor: '清鲜', how: '排骨焯水后炖 40 分钟，下冬瓜再煮 10 分钟，少盐。' },
    { n: '莲藕排骨汤', need: ['莲藕'], oil: 40, flavor: '清鲜', how: '排骨焯水后与藕块一起炖 50 分钟，少盐。' },
    { n: '白萝卜炖排骨', need: ['白萝卜'], oil: 60, flavor: '清鲜', how: '排骨焯水后加萝卜块炖 40 分钟。' }
  ],
  '虾仁': [
    { n: '西兰花炒虾仁', need: ['西兰花'], oil: 60, flavor: '咸鲜', how: '西兰花焯 1 分钟，与虾仁大火快炒 2 分钟。' },
    { n: '虾仁滑蛋', need: ['鸡蛋'], oil: 60, flavor: '鲜香', how: '虾仁滑炒变色，倒入蛋液推炒到刚凝固。' },
    { n: '白灼虾', need: [], oil: 10, flavor: '原味', how: '水开下虾煮 2 分钟，捞出蘸少量生抽。' },
    { n: '豌豆炒虾仁', need: ['豌豆'], oil: 60, flavor: '清鲜', how: '豌豆焯熟，与虾仁大火快炒 2 分钟。' },
    { n: '冬瓜虾仁汤', need: ['冬瓜'], oil: 20, flavor: '清鲜', how: '冬瓜煮软后下虾仁再煮 2 分钟，少盐。' }
  ],
  '鲈鱼': [
    { n: '清蒸鲈鱼', need: [], oil: 15, flavor: '清鲜', how: '鱼身铺姜丝，水开后蒸 8 分钟，淋少量生抽和热油。' },
    { n: '红烧鲈鱼', need: [], oil: 80, flavor: '酱香', how: '鱼两面煎定型，加葱姜和少量生抽，倒热水焖 10 分钟。' },
    { n: '香煎鲈鱼', need: [], oil: 50, flavor: '焦香', how: '鱼擦干水汽，少油中小火两面煎熟。' }
  ],
  '鳕鱼': [
    { n: '清蒸鳕鱼', need: [], oil: 15, flavor: '清鲜', how: '鱼身铺姜丝，水开后蒸 8 分钟，淋少量生抽。' },
    { n: '香煎鳕鱼', need: [], oil: 50, flavor: '焦香', how: '鱼擦干水汽，少油中小火两面煎熟。' },
    { n: '番茄鳕鱼', need: ['番茄'], oil: 60, flavor: '酸甜', how: '番茄炒出汁，下鳕鱼块煮 5 分钟，收汁少盐。' }
  ],
  '三文鱼': [
    { n: '香煎三文鱼', need: [], oil: 50, flavor: '焦香', how: '鱼擦干水汽，少油中小火两面煎到全熟。' },
    { n: '清蒸三文鱼', need: [], oil: 15, flavor: '清鲜', how: '鱼身铺姜丝，水开后蒸 8 分钟，淋少量生抽。' },
    { n: '烤三文鱼', need: [], oil: 30, flavor: '焦香', how: '鱼抹少量盐和黑胡椒，200℃ 烤 12 分钟。' }
  ],
  '鲳鱼': [
    { n: '清蒸鲳鱼', need: [], oil: 15, flavor: '清鲜', how: '鱼身铺姜丝，水开后蒸 8 分钟，淋少量生抽。' },
    { n: '红烧鲳鱼', need: [], oil: 80, flavor: '酱香', how: '鱼两面煎定型，加葱姜和少量生抽，倒热水焖 10 分钟。' },
    { n: '香煎鲳鱼', need: [], oil: 60, flavor: '焦香', how: '鱼擦干水汽，少油中小火两面煎熟。' }
  ],
  '带鱼': [
    { n: '红烧带鱼', need: [], oil: 90, flavor: '酱香', how: '带鱼段煎至两面金黄，加葱姜和少量生抽，倒热水焖 10 分钟。' },
    { n: '糖醋带鱼', need: [], oil: 100, flavor: '酸甜', how: '带鱼段煎定型，用醋和少量糖调汁翻匀收汁。' },
    { n: '香煎带鱼', need: [], oil: 70, flavor: '焦香', how: '带鱼段擦干，少油中小火两面煎熟。' }
  ],
  '黄鱼': [
    { n: '清蒸黄鱼', need: [], oil: 15, flavor: '清鲜', how: '鱼身铺姜丝，水开后蒸 8 分钟，淋少量生抽。' },
    { n: '红烧黄鱼', need: [], oil: 80, flavor: '酱香', how: '鱼两面煎定型，加葱姜和少量生抽，倒热水焖 10 分钟。' },
    { n: '香煎黄鱼', need: [], oil: 60, flavor: '焦香', how: '鱼擦干水汽，少油中小火两面煎熟。' }
  ],
  '龙利鱼': [
    { n: '番茄龙利鱼', need: ['番茄'], oil: 60, flavor: '酸甜', how: '番茄炒出汁，下鱼块煮 5 分钟，收汁少盐。' },
    { n: '清蒸龙利鱼', need: [], oil: 15, flavor: '清鲜', how: '鱼身铺姜丝，水开后蒸 8 分钟，淋少量生抽。' },
    { n: '香煎龙利鱼', need: [], oil: 50, flavor: '焦香', how: '鱼擦干水汽，少油中小火两面煎熟。' }
  ],
  '蛤蜊': [
    { n: '蒜蓉花蛤', need: [], oil: 50, flavor: '蒜香', how: '蛤蜊吐沙洗净，热锅下蒜末爆香，倒入蛤蜊炒到开口。' },
    { n: '蛤蜊豆腐汤', need: ['豆腐'], oil: 20, flavor: '鲜香', how: '水开下豆腐煮 5 分钟，下蛤蜊煮到开口，少盐。' },
    { n: '冬瓜蛤蜊汤', need: ['冬瓜'], oil: 20, flavor: '清鲜', how: '冬瓜煮软后下蛤蜊，煮到开口即可。' }
  ],
  '鱿鱼': [
    { n: '蒜蓉鱿鱼', need: [], oil: 50, flavor: '蒜香', how: '鱿鱼切圈焯 30 秒，热锅下蒜末爆香快速翻炒。' },
    { n: '彩椒炒鱿鱼', need: ['彩椒'], oil: 60, flavor: '咸鲜', how: '鱿鱼焯水后与彩椒大火快炒 2 分钟。' }
  ],
  '猪肝': [
    { n: '菠菜炒猪肝', need: ['菠菜'], oil: 80, flavor: '咸鲜', how: '猪肝切片泡水去血水，滑炒变色后下菠菜翻匀，全熟出锅。' },
    { n: '卤猪肝', need: [], oil: 10, flavor: '酱香', how: '猪肝焯水后放卤汁小火煮 20 分钟，泡凉切片。' },
    { n: '猪肝汤', need: [], oil: 20, flavor: '清鲜', how: '水开下猪肝片煮到全熟，加少量盐和葱花。' }
  ],
  '豆干': [
    { n: '芹菜炒豆干', need: ['芹菜'], oil: 60, flavor: '咸鲜', how: '豆干切条煸香，下芹菜段翻炒 2 分钟。' },
    { n: '蒜苔炒豆干', need: ['蒜苔'], oil: 60, flavor: '咸鲜', how: '豆干条煸香，下蒜苔段翻炒 3 分钟。' },
    { n: '凉拌豆干', need: [], oil: 20, flavor: '爽口', how: '豆干切丝焯一下，加蒜末、醋和几滴香油拌匀。' }
  ],
  '腐竹': [
    { n: '腐竹炒木耳', need: ['木耳'], oil: 70, flavor: '咸鲜', how: '腐竹泡软切段，与木耳一起翻炒 3 分钟。' },
    { n: '凉拌腐竹', need: [], oil: 25, flavor: '爽口', how: '腐竹泡软焯熟，加蒜末、醋和香油拌匀。' },
    { n: '芹菜炒腐竹', need: ['芹菜'], oil: 60, flavor: '咸鲜', how: '腐竹泡软切段，与芹菜段翻炒 3 分钟。' }
  ],
  '毛豆': [
    { n: '盐水毛豆', need: [], oil: 5, flavor: '原味', how: '毛豆洗净，水开加少量盐煮 8 分钟，捞出即可。' },
    { n: '毛豆炒肉', need: ['猪瘦肉'], oil: 60, flavor: '咸鲜', how: '毛豆焯熟，与肉末一起翻炒 3 分钟。' },
    { n: '毛豆炒虾仁', need: ['虾仁'], oil: 60, flavor: '清鲜', how: '毛豆焯熟，与虾仁大火快炒 2 分钟。' }
  ],
  '羊肉': [
    { n: '洋葱炒羊肉', need: ['洋葱'], oil: 70, flavor: '咸鲜', how: '羊肉片滑炒变色，下洋葱大火翻匀。' },
    { n: '白萝卜炖羊肉', need: ['白萝卜'], oil: 70, flavor: '清鲜', how: '羊肉焯水后加萝卜块和热水，小火炖 40 分钟。' },
    { n: '孜然羊肉', need: [], oil: 80, flavor: '孜然', how: '羊肉片大火快炒，出锅前撒孜然和少量盐。' }
  ]
};

/** 少数蔬菜的专属家常做法；其余蔬菜统一「清炒X」 */
const VEG_SPECIAL = {
  '茄子': { n: '红烧茄子', oil: 80, flavor: '酱香', how: '茄子切滚刀块煎软，加蒜末和少量生抽，焖 5 分钟收汁。' },
  '豆角': { n: '干煸豆角', oil: 70, flavor: '干香', how: '豆角掰段煸到表皮起皱，加蒜末和少量生抽炒匀，务必彻底熟透。' },
  '土豆': { n: '醋溜土豆丝', oil: 60, flavor: '酸香', how: '土豆切细丝泡水去淀粉，大火快炒，出锅前淋醋。' },
  '莲藕': { n: '清炒藕片', oil: 50, flavor: '清爽', how: '藕切薄片焯 1 分钟，热锅快炒，少盐出锅。' },
  '白萝卜': { n: '清炒萝卜丝', oil: 45, flavor: '清爽', how: '萝卜切丝大火快炒 3 分钟，加少量盐调味。' },
  '南瓜': { n: '蒸南瓜', oil: 0, flavor: '原味', how: '南瓜切块上锅蒸 15 分钟，蒸透即可。' },
  '菌菇': { n: '蚝油菌菇', oil: 50, flavor: '鲜香', how: '菌菇撕小朵炒软，出锅前半勺蚝油翻匀。' },
  '杏鲍菇': { n: '蚝油杏鲍菇', oil: 50, flavor: '鲜香', how: '杏鲍菇切片煎至微黄，出锅前半勺蚝油翻匀。' }
};

/** 真实汤谱：以蔬菜为汤底，need 是必须的配料；没有可用配方就不上汤 */
const SOUP_BOOK = {
  '冬瓜': [
    { n: '冬瓜排骨汤', need: ['排骨'], oil: 40, how: '排骨焯水炖 40 分钟，下冬瓜再煮 10 分钟，少盐。' },
    { n: '冬瓜虾仁汤', need: ['虾仁'], oil: 20, how: '冬瓜煮软后下虾仁再煮 2 分钟，少盐。' },
    { n: '冬瓜汤', need: [], oil: 10, how: '冬瓜切片加水煮 10 分钟，出锅前少盐。' }
  ],
  '紫菜': [
    { n: '紫菜蛋花汤', need: ['鸡蛋'], oil: 10, how: '水开后下紫菜，淋蛋液，关火少盐。' },
    { n: '紫菜汤', need: [], oil: 8, how: '水开后下紫菜煮 1 分钟，少盐。' }
  ],
  '海带': [
    { n: '海带排骨汤', need: ['排骨'], oil: 40, how: '排骨焯水炖 40 分钟，下海带再煮 10 分钟，少盐。' },
    { n: '海带豆腐汤', need: ['豆腐'], oil: 20, how: '海带煮 10 分钟后下豆腐再煮 5 分钟，少盐。' },
    { n: '海带汤', need: [], oil: 10, how: '海带洗净切丝，加水煮 10 分钟，少盐。' }
  ],
  '菌菇': [
    { n: '菌菇鸡汤', need: ['鸡肉'], oil: 40, how: '鸡肉焯水炖 30 分钟，下菌菇再煮 10 分钟，少盐。' },
    { n: '菌菇豆腐汤', need: ['豆腐'], oil: 20, how: '菌菇炒香加水煮开，下豆腐再煮 5 分钟，少盐。' },
    { n: '菌菇汤', need: [], oil: 10, how: '菌菇撕小朵，加水煮 10 分钟，出锅前少盐。' }
  ],
  '丝瓜': [
    { n: '丝瓜蛋汤', need: ['鸡蛋'], oil: 15, how: '丝瓜炒软加水煮开，淋蛋液，关火少盐。' },
    { n: '丝瓜汤', need: [], oil: 10, how: '丝瓜切片加水煮 8 分钟，少盐。' }
  ],
  '莲藕': [
    { n: '莲藕排骨汤', need: ['排骨'], oil: 40, how: '排骨焯水炖 40 分钟，下藕块再煮 20 分钟，少盐。' },
    { n: '莲藕汤', need: [], oil: 10, how: '藕切块加水煮 20 分钟，少盐。' }
  ],
  '白萝卜': [
    { n: '萝卜排骨汤', need: ['排骨'], oil: 40, how: '排骨焯水炖 40 分钟，下萝卜块再煮 15 分钟，少盐。' },
    { n: '白萝卜汤', need: [], oil: 10, how: '萝卜切丝加水煮 10 分钟，少盐。' }
  ],
  '杏鲍菇': [
    { n: '杏鲍菇汤', need: [], oil: 10, how: '杏鲍菇切片加水煮 10 分钟，出锅前少盐。' }
  ]
};

/** 绿叶菜的三种家常做法，轮换着来 */
const VEG_STYLES = [
  { label: '蒜蓉', oil: 55, name: n => `蒜蓉${n}`, how: n => `${n}焯 30 秒，热锅下蒜末爆香，回锅翻炒 1 分钟。` },
  { label: '蚝油', oil: 50, name: n => `蚝油${n}`, how: n => `${n}大火快炒，出锅前半勺蚝油翻匀。` },
  { label: '清炒', oil: 55, name: n => `${n}清炒`, how: n => `大火快炒 2 分钟，少油少盐，别炒太久。` }
];

/** 饮食记录的选项 */
const LOG_ATES = ['吃了', '吃一半', '没吃'];
const LOG_SYMPTOMS = ['没有不适', '恶心', '呕吐', '胀气', '烧心', '便秘', '腹泻'];

/* ------------------------------------------------------------
 * 自由生成模式补充食材：扩大模型可用的真实食材范围
 * ------------------------------------------------------------ */
const EXTRA_FOODS = [
  { n: '五花肉', p: '80g', kcal: 300, t: 25, role: 'protein', tags: ['meat'] },
  { n: '牛腩', p: '100g', kcal: 170, t: 60, role: 'protein', tags: ['meat'] },
  { n: '鸭肉', p: '100g', kcal: 190, t: 35, role: 'protein', tags: ['meat'] },
  { n: '鲅鱼', p: '100g', kcal: 120, t: 15, role: 'protein', tags: ['fish'] },
  { n: '扇贝', p: '6 个', kcal: 80, t: 10, role: 'protein', tags: ['fish', 'shell'] },
  { n: '蛏子', p: '150g', kcal: 60, t: 10, role: 'protein', tags: ['fish', 'shell'] },
  { n: '千张', p: '50g', kcal: 130, t: 10, role: 'protein', tags: ['tofu'] },
  { n: '豆皮', p: '50g', kcal: 120, t: 10, role: 'protein', tags: ['tofu'] },
  { n: '花生米', p: '20g', kcal: 115, t: 10, role: 'snack', tags: ['nut'] },
  { n: '银耳', p: '30g', kcal: 20, t: 30, role: 'veg', tags: ['soup'] },
  { n: '秋葵', p: '100g', kcal: 35, t: 8, role: 'veg', tags: ['green'] },
  { n: '紫甘蓝', p: '100g', kcal: 25, t: 8, role: 'veg', tags: ['green'] },
  { n: '荷兰豆', p: '100g', kcal: 30, t: 8, role: 'veg', tags: ['green'] },
  { n: '蒜苗', p: '50g', kcal: 20, t: 8, role: 'veg', tags: ['stir'] },
  { n: '韭黄', p: '50g', kcal: 20, t: 8, role: 'veg', tags: ['stir'] },
  { n: '香菜', p: '10g', kcal: 3, t: 2, role: 'condiment', tags: ['condiment'] },
  { n: '大葱', p: '20g', kcal: 8, t: 2, role: 'condiment', tags: ['condiment'] },
  { n: '小葱', p: '10g', kcal: 3, t: 2, role: 'condiment', tags: ['condiment'] },
  { n: '生姜', p: '5g', kcal: 2, t: 2, role: 'condiment', tags: ['condiment'] },
  { n: '大蒜', p: '5g', kcal: 6, t: 2, role: 'condiment', tags: ['condiment'] },
  { n: '食用油', p: '10g', kcal: 90, t: 1, role: 'condiment', tags: ['condiment'] },
  /* 采集菜谱常用的主料补充 */
  { n: '虾', p: '100g', kcal: 90, t: 8, role: 'protein', tags: ['fish', 'shell'], alias: ['红虾', '基围虾', '大虾', '河虾', '对虾', '白虾'] },
  { n: '螃蟹', p: '100g', kcal: 95, t: 15, role: 'protein', tags: ['fish', 'shell'], alias: ['蟹', '梭子蟹', '大闸蟹', '肉蟹', '河蟹'] },
  { n: '鲤鱼', p: '100g', kcal: 110, t: 20, role: 'protein', tags: ['fish'] },
  { n: '草鱼', p: '100g', kcal: 110, t: 20, role: 'protein', tags: ['fish'], alias: ['鲩鱼'] },
  { n: '鲫鱼', p: '100g', kcal: 105, t: 20, role: 'protein', tags: ['fish'] },
  { n: '鳝鱼', p: '100g', kcal: 90, t: 15, role: 'protein', tags: ['fish'], alias: ['黄鳝'] },
  { n: '小龙虾', p: '150g', kcal: 95, t: 20, role: 'protein', tags: ['fish', 'shell'], alias: ['龙虾'] },
  { n: '生蚝', p: '100g', kcal: 60, t: 10, role: 'protein', tags: ['fish', 'shell'], alias: ['牡蛎'] },
  { n: '里脊', p: '100g', kcal: 155, t: 15, role: 'protein', tags: ['meat'], alias: ['里脊肉', '猪里脊'] }
];

for (let i = 0; i < EXTRA_FOODS.length; i++) FOODS.push(EXTRA_FOODS[i]);

/* ------------------------------------------------------------
 * 忌口库：用户输入命中任一关键词即提醒
 * ------------------------------------------------------------ */
const AVOID = [
  { keys: ['山楂'], why: '容易刺激子宫收缩，孕早期尤其慎用' },
  { keys: ['桂圆', '龙眼'], why: '性温热、糖分高，浅尝即可' },
  { keys: ['生鱼片', '刺身', '生蚝', '醉虾', '醉蟹', '溏心蛋', '生鸡蛋'], why: '生食有李斯特菌与寄生虫风险' },
  { keys: ['酒', '酒酿', '啤酒', '红酒', '白酒', '料酒煮'], why: '酒精没有安全剂量，孕期应完全避免' },
  { keys: ['咖啡', '浓茶', '可乐', '奶茶'], why: '咖啡因每日不超过 200mg' },
  { keys: ['剑鱼', '鲨鱼', '方头鱼', '金枪鱼', '旗鱼'], why: '汞含量高，影响胎儿神经发育' },
  { keys: ['腌菜', '咸菜', '腊肉', '香肠', '火腿', '培根'], why: '高盐 + 亚硝酸盐，孕晚期尤其要少' },
  { keys: ['软奶酪', '生奶', '未杀菌'], why: '李斯特菌风险，奶制品要选巴氏杀菌' },
  { keys: ['人参', '阿胶', '藏红花', '当归', '鹿茸'], why: '活血类药材，需遵医嘱再吃' },
  { keys: ['螃蟹', '蟹'], why: '性寒，孕早期建议少量或避免' },
  { keys: ['薏米', '薏仁'], why: '传统上孕早期建议少用' }
];

/* ------------------------------------------------------------
 * 快捷食材分组（左侧面板点选）
 * ------------------------------------------------------------ */
const QUICK_GROUPS = [
  { title: '主食', items: ['米饭', '糙米饭', '面条', '米粉', '吐司', '贝果', '馒头', '肉包', '饺子', '馄饨', '小米', '燕麦', '红薯', '紫薯', '玉米', '土豆'] },
  { title: '蛋白', items: ['鸡蛋', '豆腐', '豆干', '腐竹', '毛豆', '鸡胸肉', '鸡翅', '鸡腿', '鸭腿', '牛肉', '羊肉', '猪瘦肉', '排骨', '虾仁', '鲈鱼', '鳕鱼', '三文鱼', '龙利鱼', '带鱼', '猪肝'] },
  { title: '乳品', items: ['牛奶', '无糖酸奶', '豆浆', '奶酪'] },
  { title: '蔬菜', items: ['菠菜', '油麦菜', '西兰花', '生菜', '青菜', '番茄', '黄瓜', '茄子', '豆角', '莲藕', '白萝卜', '娃娃菜', '包菜', '洋葱', '胡萝卜', '南瓜', '冬瓜', '菌菇', '杏鲍菇', '彩椒', '海带', '紫菜'] },
  { title: '水果', items: ['苹果', '香蕉', '蓝莓', '橙子', '梨', '葡萄', '火龙果', '樱桃', '猕猴桃', '西梅'] },
  { title: '加餐', items: ['核桃', '苏打饼干', '全麦饼干', '海苔'] }
];

/* ------------------------------------------------------------
 * 合并采集到的真实菜谱（recipes.js 需在本文件之前加载）
 * 同名菜以人工整理的 DISH_LIB 为准
 * ------------------------------------------------------------ */
if (typeof COLLECTED_RECIPES !== 'undefined') {
  const _knownDishNames = DISH_LIB.map(d => d.name);
  COLLECTED_RECIPES.forEach(r => {
    if (_knownDishNames.indexOf(r.name) === -1) {
      _knownDishNames.push(r.name);
      DISH_LIB.push(r);
    }
  });
}
