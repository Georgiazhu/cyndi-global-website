/* Read-only help for the Portal. Action names match the controls in the English UI.
 * Return null for data questions. The caller handles live lookups separately. */
(function (global) {
  'use strict';
  const home = '/portal/dashboard/';
  const sections = {
    projects: ['Projects', '?view=projects', 'shortlist.view'],
    mockups: ['Mockups', '?view=mockups', 'mockup.view'],
    inventory: ['Inventory', '?view=inventory', 'inventory.view'],
    shipping: ['Shipping orders', '?view=requisitions&sub=shipping', 'redemption.manage'],
    personal: ['Personal links', '?view=requisitions&sub=personal', 'redemption.manage'],
    public: ['Public link', '?view=requisitions&sub=public', 'redemption.manage'],
    team: ['Team', '?view=team', 'users.manage']
  };
  const steps = {showcase:['Showcase','选品展示'], shortlist:['Shortlist','入选产品'], mockups:['Mockups','设计审核'], order:['Purchase order','采购单'], invoice:['Invoice','发票']};
  const roleNames = {
    projects:['Projects','项目'], mockups:['Mockups','设计审核'], inventory:['Inventory','库存'],
    shipping:['Shipping orders','出库单'], personal:['Personal links','个人领取链接'],
    public:['Public link','公开领取链接'], team:['Team','团队管理']
  };
  const how = /\b(?:how|guide|tutorial|steps?|instructions?|where (?:do|can|to|should)|can i|can we|could i|teach|explain|difference|which (?:one|link|option|method)|why|what (?:does|is a|are the|is the difference)|help|meaning|mean|cannot|can['’]t|unable|disabled|missing|button|create|set up|generate|approve|upload|invite|place|make|edit|change|cancel|download|send|share|open|navigate|add|submit|request changes|reopen|resend|reset|pause|activate|reject|close|delete|remove|reorder|return|export|review|view|access)\b|怎么|如何|怎样|在哪(?:里|儿)?[看找点查]|去哪里|找不到|不能|不了|无法|为何|为什么|不显示|灰色|入口|区别|差别|是什么意思|说明|教程|操作|流程|创建|新建|生成|提交|设置|开通|确认|审批|添加|上传|导入|邀请|发给|发送|分享|导出|重发|重置|修改|更改|取消|删除|下载|开启|激活|暂停|关闭|撤销|申请开票|能否|可以.{0,12}吗/;
  const live = /\b(?:prj|ord|rdm|sc)-\d|\b(?:how many|how much|when|status|progress|eta|where (?:is|are)|do (?:i|we) have|has .+ (?:arrived|shipped)|what(?:'s| is) (?:my|our)|remaining|stock levels?|outstanding|recent|latest|list my|show me my)\b|多少|哪些|进度|状态|还有|剩余|什么时候|何时|到了吗|到哪|查一下|查下|发货了吗|发货了没|库存量|我的订单|我的项目|待办|最新/;
  function topic(q, zh, can, ctx) {
    const t = (en, cn) => zh ? cn : en;
    const has = key => typeof can === 'function' && !!can(key);
    const project = /^PRJ-\d{2}-\d{3,}$/.test(ctx.project || '') ? ctx.project : '';
    const guides = ctx.guides === true || ctx.insights === true ||
      (ctx.guides === undefined && !!global.document?.getElementById?.('cg-manual'));
    const match = rx => rx.test(q);
    const link = (label, path) => ({label, href:home + path});
    const manual = chapter => guides && link(t('Help Manual','操作手册'), 'help/#en-' + chapter);
    function open(area, step) {
      const [, path, cap] = sections[area];
      const label = t(...roleNames[area]);
      if (!has(cap)) return null;
      if (area === 'mockups' && !has('shortlist.view')) return link(label, path);
      if (project && step && steps[step] && has('shortlist.view')) return link(t(...steps[step]), '?project=' + project + '&step=' + step);
      if (area === 'mockups') return link(t(...roleNames.projects), '?view=projects');
      return link(label, path);
    }
    const answer = (text,...links) => ({text,links:links.filter(Boolean)});
    function guide(area, chapter, en, cn, step) {
      const action = open(area,step);
      if (!action) {
        const name = roleNames[area][zh ? 1 : 0];
        return answer(t('Your role does not include ' + name + '. Ask your company admin to check your role in Team.',
          '当前账号没有“' + name + '”权限，请联系贵公司的管理员在 Team 中核对角色。'), open('team'), manual('team'));
      }
      return answer(t(en,cn),action,manual(chapter));
    }
    const projectGuide = (step,chapter,en,cn) => guide('projects',chapter,en,cn,step);
    const campaign = (area,en,cn) => guide(area,area,en,cn);
    const personal = match(/personal (?:gift |redemption )?links?|individual links?|unique links?|(?:add|import|list of) recipients?|csv|mail invitations?|send invit(?:ations?|es?)|reminders?|(?:their own|own shipping) address|个人链接|个人领取|专属链接|一人一链|邮件邀请|名单|添加收件人|给收件人发|提醒邮件|批量邀请|自[己行].{0,8}地址/);
    const pub = match(/public (?:gift |redemption )?links?|shared links?|\bqr(?:\s?codes?)?\b|公开链接|公共链接|公开领取|共享链接|二维码|扫码|活动码/);
    const shipping = match(/shipping orders?|ship(?:ping)? (?:to |from |an? |my |items|products|goods|inventory|stock)|delivery order|send (?:items|products|goods|stock|a package)|(?:one|multiple|different) address|direct ship|出库|发货单|运单|寄送|寄出|发货|配送单|发往|寄到|寄给|寄件|寄货|收货地址|修改.{0,4}地址/);
    const mockup = match(/mock[\s-]?ups?|artwork|designs?|proofs?|pick this|request changes|post comment|设计稿?|效果图|样稿|打样图|审稿|看稿|定稿|改稿|审批图|设计图/);
    const purchase = match(/\b(?:orders?|ordering|reorder|purchase|po|moq)\b|下单|采购单|订购|订单|加单|补单|起订量|补货/);
    const stock = match(/\b(?:inventory|stock|reserved|on the way|incoming|warehouse)\b|库存|在途|预留|入库|锁库存|仓库/);
    const campaignWord = match(/campaign|redemption link|gift link|giveaway|领[取用]链接|兑换链接|活动链接|赠礼|分发链接/);
    const chan = pub ? 'public' : personal ? 'personal' : !shipping && !mockup && ['public','personal'].includes(ctx.sub) ? ctx.sub : null;
    const area = chan || 'public';
    if (match(/contact (?:a |your |my |the )?(?:cyndi|support|rep|human|customer)|talk to (?:a |your |my )?(?:human|person|rep|agent)|customer (?:service|support)|support (?:email|address)|cyndi.{0,15}(?:e-?mail address|contact)|人工|客服|联系.{0,8}(?:cyndi|辛迪|你们|负责人|客户经理)|联系方式|公司邮箱|联系邮箱/))
      return answer(t('Email info@cyndiglobal.com with a short description and the project or order number. For a screen issue, include a screenshot with private details covered. Never share a password or verification code.',
        '请发邮件至 info@cyndiglobal.com，简述问题并附项目号或订单号。页面异常可附遮住个人信息的截图，请勿提供密码或验证码。'));
    if (match(/(?:video|user|help|portal) (?:manual|guide)|\bmanual\b|video tutorial|watch .{0,12}video|操作手册|使用手册|视频教程|教学视频|帮助文档/))
      return guides ? answer(t('Open the Help Manual to search for a topic, or choose Video Guide in the sidebar to jump to a chapter.',
        '打开 Help Manual 搜索操作步骤，或在侧栏的 Video Guide 中选择对应章节。'),manual('home'),link(t('Video Guide','视频教程'),'portal-guide-v5.mp4')) :
        answer(t('Tell me what you want to do in the Portal and I’ll walk you through the steps available to your role.',
          '告诉我你想完成哪项操作，我会根据你的账号权限说明步骤。'));
    if (match(/^(?:hello|hi|hey|help|help me|start|how (?:do i|can i|to) (?:use|start using)(?: (?:this|the portal|you|this portal|the system))?|what can (?:you|i) do|what can you help (?:me )?with|how does (?:the |this )?portal work|getting started|你好|在吗|帮助|怎么用|如何使用|怎么使用|你是谁|你能做什么|你能干什么|你能帮我什么|怎么开始|新手入门|使用说明|怎么用这个系统|如何使用这个系统|如何使用门户)[?!。？！. ]*$/)) {
      const areas = ['projects','mockups','inventory','shipping','team'].filter(k=>has(sections[k][2]));
      const list = areas.map(k=>roleNames[k][zh?1:0]).join(zh?'、':', ');
      const dataHelp = has('shortlist.view') || has('catalog.view') || has('inventory.view');
      const actions = areas.map(k=>open(k)).filter(Boolean);
      return answer((list ? t('I can help with ' + list + '. ', '我可以帮助你了解' + list + '。') : '') +
        (dataHelp ? t('Enter a product name or order number to check records you can access. ', '输入产品名称或订单号即可查询有权查看的记录。') : '') +
        t('I can explain the steps, but I can’t submit or approve anything for you.',
          '你可以问具体操作步骤。我不会代你提交或审批。'),manual('home'),...[...new Map(actions.map(a=>[a.href,a])).values()].slice(0,2));
    }
    // Don't answer requests for live facts with a generic procedure.
    if (match(/\bhow (?:many|much)\b|还有多少|目前有多少|总共多少|剩多少|多少件|(?:我的|所有|全部)(?:项目|订单|采购单|出库单|发货单|库存)[?。 ]*$/) &&
        !match(/\bcan (?:i|we) (?:add|send|import|upload)|how (?:do|can|to)|如何|怎么/)) return null;
    if (match(/what (?:do|should|can) (?:i|we) do next|\bmy tasks\b|我的待办|我下一步|下一步要做什么/)) return null;
    if (match(live) && !match(how) && !match(/status mean|pending cyndi mean|action needed mean|filter|什么意思|怎么查/)) return null;
    if ((stock || purchase || shipping || mockup || match(/project|项目|价格|报价|发票/)) &&
        !match(how) && !match(/difference|tips|about|help|requisition|what is (?:reserved|in stock|on the way)|是什么|方法|需要什么|指什么|什么意思|求助|想下单|想发货/) &&
        !pub && !personal && !campaignWord) return null;
    if (match(/swag insights?|\binsights?\b|行业洞察|周边洞察|研究报告/)) {
      if (!ctx.insights) return null;
      return answer(t('Open Swag Insights in the sidebar and choose a report to read it. Select Swag Insights again to return to the collection.',
        '在侧栏打开 Swag Insights，选择一期报告阅读。再次点击 Swag Insights 可回到合集。'),link(t('Swag Insights','周边洞察'),'?view=insights'));
    }
    if (match(/log ?out|sign ?out|退出登录|登出/))
      return answer(t('Open your account menu and choose Logout.', '打开账号菜单，选择 Logout 即可退出。'));
    if (match(/sign ?in|log ?in|forgot (?:my )?password|password reset|reset (?:my )?password|no access|invitation (?:has )?expired|登录|登陆|忘记密码|重置密码|邀请过期|无法访问/))
      return answer(t('Sign in with the email on your latest company invitation. If the invite expired, ask your admin to resend it. For a forgotten password, select “Forgot password?” on the sign-in page and follow the email instructions.',
        '使用公司最新邀请邮件中的邮箱登录。邀请过期请联系管理员重新发送。忘记密码时，在登录页点击 “Forgot password?”，按邮件说明操作。'),manual('access'));
    if (!pub && !personal && !shipping && match(/teammates?|colleagues?|co-?workers?|team (?:members?|access|invitations?)|invite (?:a |an )?(?:member|user|someone|person|admin|designer)|reset access|manage users|deactivate|团队|同事|成员|添加用户|邀请用户|新增管理员|停用账号|重置访问|管理员权限/)) {
      if (match(/role|permission|deactivate|remove|disable|change access|reset access|角色|权限|停用|删除|移除|重置/))
        return guide('team','team','In Team → Members, find the person. Use the role menu to change permissions, Reset access to email a password link, or Deactivate to sign them out and remove access. Keep at least one active admin.',
          '在 Team → Members 找到成员。用角色菜单调整权限，Reset access 发送密码重置邮件，Deactivate 会让该成员退出并失去访问权限。请保留至少一位在用的管理员。');
      return guide('team','team','Go to Team → Invite a person. Enter their work email, choose a role and click Send invitation. For an expired or missing invite, use Resend under Pending invitations. Only the latest link will work.',
        '打开 Team → Invite a person，填写工作邮箱、选择角色，再点 Send invitation。若邮件过期或未收到，可在 Pending invitations 点击 Resend，之后只有最新链接有效。');
    }
    if (match(/permission|roles?|buyer|viewer|missing tab|menu items?|权限|角色|看不到菜单|没有菜单/))
      return answer(t('Your company admin assigns access in Team. Designers review mockups, buyers can see pricing and stock, and viewers see project and order summaries. A client admin can also place project orders and manage access.',
        '公司管理员可在 Team 分配权限。Designer 审核设计，Buyer 查看价格和库存，Viewer 查看项目及订单概要。Client admin 还可以提交项目采购单、管理团队权限。'), open('team'),manual('team'));
    if (match(/claim (?:my|a|your) gift|redeem (?:my|a) gift|gift recipient|verification code|cancel my request|礼品怎么[领兑]|领取礼物|如何领奖|怎么领(?:礼品|奖品)|验证码|取消我的申请/))
      return answer(t('Use your latest invitation or the organizer’s QR code. Verify your email if prompted, choose the gift and size, then select Continue. Enter shipping details, review and place the order. Save the order status link for tracking or cancellation if offered.',
        '打开最新邀请链接或扫描主办方二维码。如有提示，先验证邮箱。选择礼品和尺码，点 Continue，填写收货信息并核对后提交。请保存订单状态链接，可用于追踪或在仍允许时取消申请。'),manual('claim'));
    const compareWays = (personal && pub) || ((personal || pub) && shipping && match(/difference|compare|\bvs\b|区别|对比|差别/));
    if (compareWays || (match(/shipping options?|which .{0,16}(?:link|shipping method|requisition)|\brequisitions?\b|寄送方式|分发方式|发放方式|如何分发|怎么领用|个人和公开|链接.{0,6}区别/) && !pub && !personal && !shipping) || match(/^(?:出库|出库方式|出库流程|怎么出库|如何出库)[？?]*$/)) {
      if (!has('redemption.manage')) return guide('shipping','send','','');
      return answer(t('Use Shipping orders for one known address. Use Personal links for a named list so each person can choose items and enter an address. Use Public link for an event QR code. Each public request needs approval.',
        '已知一个收货地址时用 Shipping orders。已有名单、希望每人自选礼品并填写地址时用 Personal links。活动现场扫码领取用 Public link，每份申请都需要审批。'),open('shipping'),open('personal'),open('public'));
    }
    if ((personal || pub || campaignWord || (!purchase && !stock && !match(/项目|project/))) &&
        match(/export (?:the )?(?:list|records|csv|recipients?|requests?)|导出(?:公开|个人|活动|领取|收件人|名单|申请|记录|csv)/) && !match(/qr|二维码/)) {
      if (!has('redemption.manage')) return guide('personal','personal','','');
      return answer(t('Open the campaign and select Export CSV. For Personal links it’s under Recipients. For Public link it’s under Requests and requires approval access. Keep the file private.',
        '打开活动，在 Personal links 的 Recipients 或 Public link 的 Requests 区域点击 Export CSV。公开链接的申请记录需要审批权限，请妥善保管下载的文件。'),open('personal'),has('redemption.approve') && open('public'));
    }
    if ((chan || campaignWord) && !purchase && !match(/project|项目/) && match(/pause|resume|close|delete|stop accepting|disable link|暂停|关闭|停止|恢复|删除|结束活动/))
      return campaign(area,'Open the campaign. Pause stops new requests temporarily and Resume restarts them. Close permanently ends the campaign. Check pending requests before confirming.',
        '打开活动。Pause 暂停新申请，Resume 恢复。Close 会永久结束活动，确认前请核对仍在等待审批的申请。');
    if ((chan || campaignWord || match(/领取申请|兑换申请|redemption requests?|gift requests?/)) && !mockup && match(/approve (?:a |the |an |my )?(?:request|redemption|order)|approve selected|reject|pending requests?|approve.*(?:link|gift)|审批|批准|拒绝|审核申请/)) {
      if (!has('redemption.approve')) return answer(t('Ask a team member with approval access to review the requests.', '请让有领取审批权限的团队成员处理申请。'),open(area));
      if (!chan) return answer(t('Open the campaign. For Public link, review Requests. For Personal links, check Waiting for your approval. Review the items before selecting Approve or Reject. Rejecting releases reserved units.',
        '打开活动。公开链接在 Requests 中审批，个人链接在 Waiting for your approval 中审批。核对商品后点 Approve 或 Reject，拒绝后会释放预留库存。'),open('public'),open('personal'));
      return campaign(area,area==='public'?'Open the public campaign → Requests. Review each recipient, item and quantity, then select Approve or Reject. For multiple requests, select them and use Approve selected or Reject selected. Choose a reason for rejections.':
        'Open the personal campaign → Waiting for your approval. Review the items, then choose Approve or Reject and release stock. Only campaigns with Approval step enabled require this review.',
        area==='public'?'打开公开活动中的 Requests，核对申请人、商品和数量后点 Approve 或 Reject。也可勾选多条后批量审批，拒绝时需选择原因。':
        '打开个人链接活动中的 Waiting for your approval，核对商品后点 Approve 或 Reject and release stock。仅开启 Approval step 的活动需要审批。');
    }
    if ((chan || campaignWord) && match(/deadline|last day|end date|time zone|截止|结束日期|时区/))
      return campaign(area,'In Basics, set Last day. The campaign runs through the end of that date in UTC. Leave it blank for no deadline.',
        '在 Basics 中设置 Last day，活动持续到该日期的 UTC 当天结束。留空表示不设截止日期。');
    if (pub || (!personal && chan==='public' && match(/activate|hold time|update link|export|限制|激活|导出/))) {
      if (match(/update link|replace link|change (?:the )?(?:public )?link|rotate|更换链接|更新链接|旧二维码|旧链接/))
        return campaign('public','Update link invalidates the old URL and every QR code based on it immediately. Share the new URL and replace any printed QR codes.',
          '点击 Update link 后，旧链接和旧二维码会立即失效。请重新分享新链接，并替换已印刷或已发布的二维码。');
      if (match(/hold time|hold period|expire|自动释放|保留时间|保留期|过期/))
        return campaign('public','Under Products and rules, set Hold time to 3, 7 or 14 days. A pending request reserves stock until approval, rejection or expiry. On expiry the stock is released.',
          '在 Products and rules 中将 Hold time 设为 3、7 或 14 天。待审批申请会预留库存，超期未处理时申请失效、库存释放。');
      if (match(/cannot activate|can['’]t activate|unable to activate|activation failed|无法激活|不能激活|激活失败/))
        return campaign('public','Check the activation message. If an item has no inventory record, contact Cyndi. If every item is out of stock, change the products or wait for replenishment. A bot-check warning also needs Cyndi’s help.',
          '先查看激活提示。若商品缺少库存记录或人机验证未配置，请联系 Cyndi。若商品都缺货，请更换商品或等待补货。');
      if (match(/(?:download|save|print|share|copy|下载|导出|打印|分享|复制).{0,20}(?:qr|二维码|链接|link)|(?:qr|二维码).{0,12}(?:download|下载|导出|打印)/))
        return campaign('public','Open Requisitions → Public link → Open. Use Copy link, Download PNG or Download SVG. Check that the campaign is Live before sharing. Update link invalidates the old QR code.',
          '在 Requisitions → Public link 点击 Open，选 Copy link、Download PNG 或 Download SVG。分享前确认活动为 Live。点击 Update link 会让旧二维码失效。');
      return campaign('public','In Requisitions → Public link, click + New public link campaign. Enter the title, choose products and set limits and Hold time. Select Save campaign, then Open preview and Activate. Once Live, copy the link or download the QR code. Approve requests before shipment.',
        '在 Requisitions → Public link 点 + New public link campaign，填写标题，选择商品，设置数量限制与 Hold time。点 Save campaign，预览后点 Activate。显示 Live 后即可复制链接或下载二维码。每份申请需审批后才发货。');
    }
    if (personal || (chan==='personal' && match(/activate|resend|e-?mail|approval step|重发|邮件|激活/))) {
      if (match(/csv|import|upload|add recipients|recipient list|导入|上传|名单|添加收件人/))
        return campaign('personal','Open the campaign → + Add recipients. Paste one name and email per line separated by a comma, or use a CSV with columns name and email (1 MB maximum). Select Check the list, confirm and add recipients. Limit 1,000 per import and 2,000 per campaign.',
          '在活动里点 + Add recipients，每行填一人，姓名与邮箱用逗号分隔。也可上传列名为 name 和 email 的 CSV，最大 1 MB。点击 Check the list，确认后添加。每次最多 1,000 人，每个活动最多 2,000 人。');
      if (match(/resend|didn.t receive|not received|wrong e-?mail|replace e-?mail|remind|failed|重发|没收到|未收到|邮箱.*错|提醒|发送失败/))
        return campaign('personal','Check that the campaign is Live and confirm the address. For unused invitations, use Resend or Replace e-mail. Replacing the email invalidates the old link. Send reminders applies after three days to people who haven’t ordered, up to two reminders per person.',
          '先确认活动已上线、邮箱正确。未使用的邀请可点 Resend 或 Replace e-mail，更换邮箱会使旧链接失效。邀请满 3 天且未下单者可收到提醒，每人最多两次。');
      return campaign('personal','Go to Requisitions → Personal links → + New personal links campaign. Choose products, limits and whether to enable Approval step. Save campaign, preview and Activate. Use + Add recipients, Check the list and confirm the import. Click Send invitations to email each person a unique link.',
        '在 Requisitions → Personal links 点 + New personal links campaign，选择商品、限额和是否开启 Approval step。点 Save campaign，预览后 Activate。点 + Add recipients 添加收件人，Check the list 并确认导入，再点 Send invitations，每人会收到专属链接。');
    }
    if (campaignWord) {
      if (!has('redemption.manage')) return guide('personal','send','','');
      return answer(t('Use Personal links to email each recipient a unique link, or Public link to share a QR code. Save campaign creates a draft. Review it with Open preview, then Activate when ready.',
        '如需邮件逐人发送，用 Personal links。现场扫码领取用 Public link。Save campaign 仅保存为草稿，先点 Open preview 核对，再点 Activate 上线。'),open('personal'),open('public'),manual('send'));
    }
    if (match(/tracking|track (?:an? |my |the )?(?:purchase |shipping )?(?:shipment|order|package|delivery)|物流|追踪|跟踪|查快递|运单号|快递单号/)) {
      if (!match(how) && !match(/^tracking$|^物流$/)) return null;
      return answer(t('For goods headed to the warehouse, open the project → Purchase order → your order → Shipments. For items sent out of stock, open Requisitions → Shipping orders and check Tracking. Gift recipients can use their saved order status link.',
        '查入库运输，打开项目 → Purchase order → 对应订单 → Shipments。查仓库寄出的包裹，在 Requisitions → Shipping orders 看 Tracking。礼品领取人可用提交后保存的订单状态链接。'),
        has('order.view') && open('projects','order'),open('shipping'),manual('ship'));
    }
    if (shipping || match(/change (?:my |the )?(?:delivery |shipping )?address|wrong address|多地址|地址填错|更改地址|修改地址/)) {
      if (match(/cancel|wrong|edit|correct|change|modify|取消|错误|填错|修改|更改|撤销/))
        return guide('shipping','ship','Open Requisitions → Shipping orders → View. If Cancel this order is available, confirm cancellation and check that it succeeded before creating a replacement. Otherwise, contact Cyndi immediately with the shipping order number.',
          '在 Requisitions → Shipping orders 点 View。如仍有 Cancel this order，确认取消成功后再创建新单。若已不能取消，请尽快将发货单号发给 Cyndi。');
      if (match(/check|find|view|list|see (?:my|our)|查(?:看|询)|哪里看|在哪看/))
        return guide('shipping','ship','Go to Requisitions → Shipping orders. Locate the order number, then choose View to see the destination, items and shipment. Tracking appears once Cyndi records the dispatch.',
          '打开 Requisitions → Shipping orders，找到发货单号，点 View 查看目的地、商品和物流。Cyndi 登记发货后，Tracking 栏会显示物流信息。');
      if (match(/multiple|different addresses|more than one|多(?:个|处|人|地址)|不同(?:的)?(?:地址|人)/))
        return answer(t('Create one shipping order per address. If recipients should enter their own addresses, send Personal links instead.', '每个收货地址需单独建一张发货单。希望收件人自己填地址时，可用 Personal links。'),open('shipping'),open('personal'),manual('send'));
      if (has('redemption.manage') && !has('inventory.view')) return answer(t('Creating a shipping order also requires Inventory access. Ask your company admin for help.', '新建发货单还需要 Inventory 权限，请联系公司管理员。'),open('shipping'));
      return guide('shipping','ship','In Requisitions → Shipping orders, click + New shipping order. Choose quantities by product, color and size. Enter one destination and review the address and items. Click Generate shipping order once and save the number. Tracking appears here after dispatch.',
        '打开 Requisitions → Shipping orders，点 + New shipping order。按产品、颜色和尺码填数量，填写一个收货地址。核对商品与地址后点一次 Generate shipping order，保存单号。发出后可在 Tracking 查看物流。');
    }
    if (match(/invoice|billing|发票|开票|账单/))
      return projectGuide('invoice','order','Open your project and check Invoice. If it’s unavailable or awaiting issue, email your Cyndi representative with the purchase order number and billing details. A quote is separate from an invoice.',
        '请在项目里查看 Invoice。若入口未开放或显示等待开票，请将采购单号和开票资料发给 Cyndi 对接人。报价单和发票是两份不同文件。');
    if (stock && !mockup && !match(/place .*order|下单|采购数量/)) {
      if (match(/deliver|receive|check(?:ed)? in|arrived|签收|入库|到仓|到货/))
        return guide('inventory','stock','Carrier delivery and warehouse check-in are separate. Cyndi counts and records each batch before it becomes available. Refresh Inventory. On a received or partly received purchase order, View in Inventory filters the list to that order.',
          '承运商签收后，仓库还要逐批清点并登记，登记后才可用。请在 Inventory 点 Refresh。采购单显示 Received 或 Partly received 时，可点 View in Inventory 查看对应商品。');
      return guide('inventory','stock','Open Inventory and click Refresh. Search by product, SKU, color or size. In stock is available to ship and already excludes Reserved. On the way shows units awaiting warehouse check-in after price acceptance. Use Show all to clear an order filter.',
        '在 Inventory 点 Refresh，可按产品、SKU、颜色或尺码搜索。In stock 是可发数量，已扣除 Reserved 预留量，无需再次相减。On the way 是确认价格后待入库的数量。点 Show all 取消订单筛选。');
    }
    if (match(/new project|start (?:a )?project|create (?:a )?project|launch (?:a )?project|新建项目|新增项目|创建项目|发起项目|开项目|新项目/))
      return answer(t('Cyndi sets up each project. Email info@cyndiglobal.com with the products you need, approximate quantities, destination and target date. Once the Showcase is ready, open it in Projects.',
        '项目由 Cyndi 建立。请将产品需求、预计数量、目的地和期望交期发至 info@cyndiglobal.com。选品页面准备好后，可从 Projects 进入 Showcase。'),open('projects'),manual('pick'));
    if (match(/mark as completed|close (?:the |a )?project|complete (?:the |a )?project|结束项目|完成项目|关闭项目|项目结项/))
      return projectGuide('order','order','If your project shows Mark as completed, use it only after all batches have been placed. Once you confirm, the project remains visible but can’t take new orders. Keep it open if you plan to reorder.',
        '如果项目页出现 Mark as completed，请确认全部批次均已下单后再点。确认完成后仍可查看项目，但不能再下新单。如有补单计划，请先保留项目。');
    if (mockup && !match(/place .*order|下单|创建采购单/)) {
      const help = (en,cn) => guide('mockups','design',en,cn,'mockups');
      if (!has('mockup.approve')) return help('Your role does not include approval. Ask a designer or company admin to review the mockup.', '当前账号不能确认设计，请联系设计师或公司管理员审核。');
      if (match(/undo|unapprove|wrong|revoke|already approved|撤回|撤销|批错|选错|已批准|已通过/))
        return help('In Mockups, open the product and select Undo approval if available. Review the design and approve it again. If approvals are locked, ask Cyndi what can still be changed.', '在 Mockups 打开商品，如有 Undo approval 可撤销，再核对并重新批准。若审核已锁定，请联系 Cyndi 确认可调整范围。');
      if (match(/change|revision|revise|feedback|comment|edit|reject|ask for|修改|调整|退回|反馈|拒绝|留言|评论|改稿/))
        return help('Open the product in Mockups. Describe the changes, attach a reference image if helpful and select Request changes. Post comment is for questions and notes and does not send the design back for revision.',
          '在 Mockups 打开对应商品，写明修改要求，可附参考图，再点 Request changes。Post comment 用于提问和留言，不会让设计稿退回修改。');
      return help('In Mockups, open the product and check the artwork. For one design, click Approve and confirm. For several, click Pick this, then Approve option and confirm. Picking alone does not approve a design. Repeat for each product.',
        '在 Mockups 打开商品核对设计。单款直接点 Approve 并确认。多款先点 Pick this，再点对应的 Approve option 并确认。只选中不算批准，每个商品都要单独确认。');
    }
    if (match(/catalog(?:ue)?|商品目录|产品目录|目录商品/)) {
      if (!has('catalog.view')) return answer(t('Ask your company admin for Catalog access.', '请联系公司管理员申请 Catalog 权限。'),manual('team'));
      return answer(has('selection.edit') ? t('In Catalog, find the product and choose Ask Cyndi to add to a project. Select your project and click Send request. After Cyndi adds it, open the project’s Showcase and add it to your shortlist.',
        '在 Catalog 找到商品，点 Ask Cyndi to add to a project，选择项目后点 Send request。Cyndi 添加后，打开项目的 Showcase 加入选品清单。') :
        t('Open Catalog in the sidebar to browse products. To add one to a project, share the product and project number with your company admin.', '在侧栏点 Catalog 浏览产品。如需加入项目，请将产品和项目号发给公司管理员。'),open('projects'),manual('pick'));
    }
    if (match(/short\s?list|showcase|pick products|choose products|select products|product selection|选品|挑选商品|挑选产品|添加产品|选择产品|选择商品|选购|选单/)) {
      if (!has('selection.edit')) return projectGuide('shortlist','pick','Open Projects → your project → Shortlist to see the selection. A company admin can add products and submit the list.', '在 Projects 打开项目，进入 Shortlist 查看选品。添加产品和提交清单需要公司管理员操作。');
      if (match(/reopen|edit|change|remove|after submi|撤回|重开|修改|删除|重新|提交后/))
        return projectGuide('shortlist','pick','Before the first purchase order, use Reopen to edit if available. Change the draft, save it and select Submit to Cyndi again. Reopening can invalidate pending mockups. Check which designs need approval again.',
          '首张采购单创建前，如有 Reopen to edit 可重新编辑。修改并保存草稿，再点 Submit to Cyndi。重开会影响待审设计，提交后请重新检查需要确认的设计。');
      if (match(/can.t|cannot|why|disabled|grey|gray|不能|无法|点不了|灰色|为什么/))
        return projectGuide('shortlist','pick','Check that the Showcase is published and the list has at least one item. Remove lines marked No longer offered and click Save draft after changes. A company admin can then use Submit to Cyndi.',
          '请确认 Showcase 已发布且至少选了一件商品。移除标为 No longer offered 的项目，修改后点 Save draft，再由公司管理员点 Submit to Cyndi。');
      return projectGuide('showcase','pick','Open Projects → your project → Showcase. Select Add to shortlist for each product, add any notes and confirm. In Shortlist, click Review & submit, save edits and select Submit to Cyndi. Choose sizes and quantities later at the purchase order step.',
        '在 Projects 打开项目，进入 Showcase，逐个点 Add to shortlist，可添加备注并确认。打开 Shortlist → Review & submit，保存修改，再点 Submit to Cyndi。尺码和数量留到采购下单时填写。');
    }
    if (match(/price|pricing|quote|quotation|shipping (?:cost|charge|fee)|fees|报价|价格|费用|运费|金额/)) {
      if (!has('price.view') || !has('order.view')) return answer(t('Project order amounts are visible to authorized admins. Ask your company admin to review the quote with you.', '项目采购单金额仅对有相应权限的管理员可见，请联系公司管理员核对报价。'),open('projects','order'),manual('order'));
      return projectGuide('order','order','In Purchase order, expand the order. Pricing pending means Cyndi is confirming fees and shipping. When Final price ready appears, check the breakdown. Use Accept final price to confirm, or Question the price to explain a discrepancy and request a review.',
        '在 Purchase order 展开订单。Pricing pending 表示 Cyndi 正在核算费用和运费。看到 Final price ready 后核对明细，确认无误再点 Accept final price。如有疑问，点 Question the price 说明原因并提交复核。');
    }
    if (purchase) {
      if (match(/check|view|find|look up|locate|see (?:my|our)|查订单|查询|查看|哪里看|在哪看|订单明细/))
        return projectGuide('order','order','Open Projects and search for the project by name or number. Choose Purchase order and expand an order to see the details your role allows. Use Show more for older orders.',
          '在 Projects 按项目名称或编号搜索，打开项目的 Purchase order。展开订单即可查看当前角色可见的明细，点 Show more 查看较早订单。');
      if (match(/cancel|delete|edit|modify|amend|duplicate|submitted twice|撤销|修改|取消|删除|重复/))
        return answer(t('For a submitted purchase order, contact Cyndi with the order number before trying to change or cancel it. For a warehouse shipping order, use Shipping orders → View → Cancel this order if available.',
          '已提交的采购单如需修改或取消，请先提供订单号联系 Cyndi。若是仓库发货单，可在 Shipping orders → View 查看是否仍可点 Cancel this order。'),open('projects','order'),open('shipping'));
      if (!has('order.confirm')) return answer(t('A client admin places project purchase orders. Send your admin the project number and quantities by color and size.', '项目采购单由公司管理员提交。请把项目号及各颜色、尺码的数量发给管理员。'),open('projects','order'),manual('order'));
      if (match(/reorder|more of|another order|additional|second batch|补单|加单|再下|追加|补货/))
        return projectGuide('order','order','Keep the project open. In Purchase order, select New order and enter only the extra quantities. Review the new batch before you click Place order.',
          '保持项目开放。在 Purchase order 点 New order，只填本次追加的数量，核对后再点 Place order。');
      if (match(/moq|minimum order|起订量|最低订购/))
        return projectGuide('order','order','In New order, enter quantities by color and size. If the total is below the product minimum, the form shows a warning and Cyndi needs to confirm the price.',
          '在 New order 按颜色和尺码填写数量。若商品总数低于起订量，页面会显示提示，价格需由 Cyndi 进一步确认。');
      return projectGuide('order','order','After all mockups are approved, open the active project → Purchase order → New order. Enter quantities by color and size, review them and click Place order once. Save the order number. Check the final price when Cyndi adds fees and shipping.',
        '所有设计都批准后，打开未结项的项目 → Purchase order → New order。按颜色和尺码填数量，核对后点一次 Place order，保存订单号。Cyndi 补充费用和运费后，请核对最终价格。');
    }
    if (match(/project|pending cyndi|action needed|next step|what do i do next|项目|下一步|待处理|等待处理/))
      return projectGuide(null,'pick','Go to Projects → All projects and search by project name or number. Open a project to see its current step. Action needed means your team has a task. Pending Cyndi means Cyndi handles the next step. Completed projects can’t take new orders.',
        '在 Projects → All projects 按项目名称或编号搜索，打开项目查看当前步骤。Action needed 表示需要你方处理，Pending Cyndi 表示下一步由 Cyndi 处理，Completed 表示已结项，无法再下单。');
    return null;
  }
  global.CyndiHelpTopics = function(question,zh,can,context) {
    const q = String(question || '').normalize('NFKC').toLowerCase().trim().replace(/\s+/g,' ').slice(0,1200);
    if (!q) return null;
    const ctx = context || {};
    // Treat an explicit comparison as one question. Deduplicate answers for compound instructions.
    if (!/difference|compare|\bvs\b|区别|对比|差别/.test(q)) {
      const pieces = q.split(/[?？;；\n]+|\band (?=how |where |can i |what |why )|以及(?=如何|怎么)|还有(?=如何|怎么)/).map(x=>x.trim()).filter(Boolean);
      if (pieces.length > 1) {
        const out = pieces.slice(0,3).map(x=>topic(x,zh,can,ctx));
        if (out.every(Boolean)) {
          const links = [...new Map(out.flatMap(r=>r.links).map(l=>[l.href,l])).values()];
          return {text:[...new Set(out.map(r=>r.text))].join('\n\n'),links:links.slice(0,5)};
        }
      }
    }
    return topic(q,zh,can,ctx);
  };
})(window);
