/**
 * National Administrative Divisions & Urban Landmarks Gazetteer (全国行政区划与常用地名)
 * Covers Provincial, Municipal, District/County, and Common Street/Road prefixes
 * @module maskra/core/pii/gazetteers/admin-divisions
 */

/** Provincial level administrative divisions (34 entities, full names and abbreviations) */
export const PROVINCIAL_DIVISIONS: string[] = [
  '北京市', '天津市', '河北省', '山西省', '内蒙古自治区',
  '辽宁省', '吉林省', '黑龙江省', '上海市', '江苏省',
  '浙江省', '安徽省', '福建省', '江西省', '山东省',
  '河南省', '湖北省', '湖南省', '广东省', '广西壮族自治区',
  '海南省', '重庆市', '四川省', '贵州省', '云南省',
  '西藏自治区', '陕西省', '甘肃省', '青海省', '宁夏回族自治区',
  '新疆维吾尔自治区', '香港特别行政区', '澳门特别行政区', '台湾省',
  // Short / Common names
  '北京', '天津', '河北', '山西', '内蒙古',
  '辽宁', '吉林', '黑龙江', '上海', '江苏',
  '浙江', '安徽', '福建', '江西', '山东',
  '河南', '湖北', '湖南', '广东', '广西',
  '海南', '重庆', '四川', '贵州', '云南',
  '西藏', '陕西', '甘肃', '青海', '宁夏',
  '新疆', '香港', '澳门', '台湾',
];

/** Core Prefectures and Major Metropolises */
export const MAJOR_CITIES: string[] = [
  '广州市', '深圳市', '杭州市', '南京市', '成都市',
  '武汉市', '西安市', '苏州市', '郑州市', '长沙市',
  '青岛市', '宁波市', '东莞市', '佛山市', '合肥市',
  '福州市', '厦门市', '昆明市', '沈阳市', '济南市',
  '大连市', '长春市', '哈尔滨市', '贵阳市', '南宁市',
  '石家庄市', '太原市', '南昌市', '无锡市', '常州市',
  // Short city names
  '广州', '深圳', '杭州', '南京', '成都',
  '武汉', '西安', '苏州', '郑州', '长沙',
  '青岛', '宁波', '东莞', '佛山', '合肥',
  '福州', '厦门', '昆明', '沈阳', '济南',
];

/** Core Urban Districts & Counties */
export const CORE_DISTRICTS: string[] = [
  // Beijing
  '海淀区', '朝阳区', '西城区', '东城区', '丰台区', '石景山区',
  '昌平区', '大兴区', '通州区', '顺义区', '房山区', '门头沟区',
  '平谷区', '怀柔区', '密云区', '延庆区',
  // Shanghai
  '浦东新区', '黄浦区', '静安区', '徐汇区', '长宁区', '普陀区',
  '虹口区', '杨浦区', '闵行区', '宝山区', '嘉定区', '松江区',
  '青浦区', '奉贤区', '金山区', '崇明区',
  // Shenzhen
  '南山区', '福田区', '罗湖区', '宝安区', '龙岗区', '龙华区',
  '光明区', '坪山区', '盐田区', '大鹏新区',
  // Guangzhou
  '天河区', '越秀区', '海珠区', '白云区', '荔湾区', '黄埔区',
  '番禺区', '花都区', '南沙区', '从化区', '增城区',
  // Hangzhou
  '西湖区', '滨江区', '余杭区', '萧山区', '拱墅区', '上城区', '钱塘区',
  // Nanjing
  '玄武区', '秦淮区', '建邺区', '鼓楼区', '栖霞区', '雨花台区', '江宁区',
  // Chengdu
  '武侯区', '锦江区', '青羊区', '金牛区', '成华区', '高新区', '天府新区',
  // Wuhan
  '江岸区', '江汉区', '硚口区', '汉阳区', '武昌区', '青山区', '洪山区',
  // Xi'an
  '雁塔区', '碑林区', '莲湖区', '新城区', '未央区', '长安区',
];

/** Prominent Technology Hubs & Commercial Landmarks */
export const PROMINENT_LANDMARKS: string[] = [
  '中关村', '中关村南大街', '中关村东路', '知春路', '五道口',
  '金融街', 'CBD', '国贸', '望京', '上地', '西二旗',
  '陆家嘴', '张江高科', '徐家汇', '外滩', '虹桥',
  '科技园', '软件园', '科学城', '生物医药基地',
  '粤海街道', '华强北', '前海', '后海', '车公庙',
  '未来科技城', '钱江新城', '滨江高新',
];

/** Combined administrative and landmark divisions */
export const ALL_ADMIN_DIVISIONS: string[] = [
  ...PROVINCIAL_DIVISIONS,
  ...MAJOR_CITIES,
  ...CORE_DISTRICTS,
  ...PROMINENT_LANDMARKS,
];
