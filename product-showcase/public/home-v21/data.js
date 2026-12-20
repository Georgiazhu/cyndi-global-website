const base='', shop='/shop',portal='/portal/login/',track='/services/shipping',
catalog={
'Apparel':'T-shirts:tshirts|Polos:polos|Hoodies & Crewnecks:hoodies|Zips:zips|Jackets & Outerwear:jackets|Sports Shorts:shorts',
'Headwear':'Hats:hats|Beanies:beanies|Bucket Hats:buckethats|Visors:visors',
'Bags':'Backpacks:backpacks|Totes:totes|Sling Bags:sling|Drawstring Bags:drawstring|Luggage:luggage|Duffels',
'Footwear':'Socks:socks|Sneakers:sneakers|Slippers:slippers|Sandals:sandals|FlipFlops & Clogs:flipflops',
'Drinkware':'Water Bottles:bottles|Tumblers:tumblers|Mugs:mugs|Camp Cups:campcups|Accessories:accessories',
'Office':'Notebooks & Pens|Desk Accessories','Tech':'Audio|Chargers|Wearables|Travel Adapters|Tech Accessories','Lifestyle & Outdoor':'Home & Wellness|Towels & Blankets|Travel Accessories|Outdoor Living|Sun & Rain','Events Essentials':'Signage & Banners|Flash Cards|Stickers|Booklets|Standup Displays|Themed Balloons'},
solutions=[
['Kitting','Combine products, inserts and packaging in one box. Ship in bulk or send each kit to an individual address.'],
['Office Furniture Procurement','Source furniture for a new office or a workspace refresh.','/services/office-furniture'],
['Booth Construction & Exhibit Fabrication','Design and build a custom exhibit for your next trade show.','/services/exhibit-fabrication']],
faq=[['Who pays import duties?','Ask us to confirm the shipping terms for each destination. Where delivered duty paid (DDP) is available and quoted, the sender covers applicable import duties and taxes.'],['Which countries can you deliver to?','Send us the item, destinations and required arrival dates. We check available routes, local restrictions and courier options for each shipment.'],['Can I reuse products from an earlier project?','Yes. Check available stock by size and color in the portal. If a new batch is needed, we can quote the shortfall and check production timing.'],['Do you support single sign-on?','Yes. The client portal supports OIDC single sign-on.'],['Which currencies do you support?','We support multiple currencies for pricing and settlement. Confirm your preferred currency with our team.']]


const menus={
swag:[
 ['Products & design', [['Browse products',shop],['Choose a category','#products'],['Kit collections','/home-v21/studio#kits'],['Try your logo','/home-v21/studio#studio']]],
 ['Merchandise', [['Custom swag for quant firms','/quant-finance/custom-swag/'],['Kitting','#kitting'],['Sample approval','/quant-finance/custom-swag/#fulfillment'],['Ordering process','#steps']]],
 ['Stock & delivery', [['Allocate stock by event','/quant-finance/fulfillment/#planner'],['Compare delivery options','/quant-finance/fulfillment/#delivery'],['Warehousing','/services/warehousing'],['Track a shipment',track]]],
 ['Client portal', [['Orders & inventory','#client'],['Reusing stock','/quant-finance/fulfillment/#leftovers'],['Frequently asked questions','#faq']]]],
social:[
 ['Employer branding',[['Recruiting content for quant firms','/quant-finance/employer-branding/'],['Review & approvals','/quant-finance/employer-branding/#approval']]],
 ['Production',[['Channel management','#channels'],['Brand photography','#photography'],['Video production','#video']]],
 ['Examples',[['Compare eight channels','/quant-finance/employer-branding/#channels'],['Watch the social cut','play1']]]],
events:[
 ['Plan an event',[['Campus recruiting','/quant-finance/campus-recruiting/'],['Event planning','#planning'],['On-site distribution','#distribution'],['Event essentials','#essentials']]],
 ['Spaces & exhibits',[[solutions[2][0],solutions[2][2]],[solutions[1][0],solutions[1][2]],['Watch the booth build','play2']]],
 ['Case studies',[['Mini keyboard workshop','/work/keyboard-workshop/'],['Squishy Lab','/work/squishy-lab/'],['Vintage Swag Day','/work/vintage-swag-day/']]]]
}
