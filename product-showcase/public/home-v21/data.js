const base='', shop='/shop.html',portal='/portal/login/',track='/services/shipping',
catalog={
'Apparel':'T-shirts:tshirts|Polos:polos|Hoodies & Crewnecks:hoodies|Zips:zips|Jackets & Outerwear:jackets|Sports Shorts:shorts',
'Headwear':'Hats:hats|Beanies:beanies|Bucket Hats:buckethats|Visors:visors',
'Bags':'Backpacks:backpacks|Totes:totes|Sling Bags:sling|Drawstring Bags:drawstring|Luggage:luggage|Duffels',
'Footwear':'Socks:socks|Sneakers:sneakers|Slippers:slippers|Sandals:sandals|FlipFlops & Clogs:flipflops',
'Drinkware':'Water Bottles:bottles|Tumblers:tumblers|Mugs:mugs|Camp Cups:campcups|Accessories:accessories',
'Office':'Notebooks & Pens|Desk Accessories','Tech':'Audio|Chargers|Wearables|Travel Adapters|Tech Accessories','Lifestyle & Outdoor':'Home & Wellness|Towels & Blankets|Travel Accessories|Outdoor Living|Sun & Rain','Events Essentials':'Signage & Banners|Flash Cards|Stickers|Booklets|Standup Displays|Themed Balloons'},
solutions=[
['Kitting','Combine products, inserts and packaging in one box. Ship in bulk or send each kit to an individual address.'],
['Office Furniture Procurement','Source furniture for a new office or a workspace refresh.','/services/office-furniture.html'],
['Booth Construction & Exhibit Fabrication','Design and build a custom exhibit for your next trade show.','/services/exhibit-fabrication.html']],
faq=[['Who pays import duties?','For DDP shipments, Cyndi Global handles import clearance. Import duties and applicable taxes are included in the quote, so recipients do not pay them at delivery.'],['Which countries can you deliver to?','More than 200 countries and regions, including the US, Canada, the UK, the EU, Australia, Japan, Korea, Singapore, Malaysia and Thailand. Local carriers handle the last mile.'],['Can I reuse products from an earlier project?','Yes. We re-quote reused items and your quote is valid for 30 days.'],['Do you support single sign-on?','Yes. The client portal supports OIDC single sign-on.'],['Which currencies do you support?','We support multiple currencies for pricing and settlement. Confirm your preferred currency with our team.']]

const proposals='/portal/login/?next=%2Fportal%2Fdashboard%2F%3Fview%3Dshowcase'
const menus={
swag:[
['Products & design',[['Shop all swag',shop],['Product categories','#products'],['Collections','/home-v21/studio#kits'],['Design studio','/home-v21/studio#studio'],['Showcase','/showcase/']]],
['Swag programs',[['Custom swag for quant firms','/quant-finance/custom-swag/'],['AI & tech swag','/ai-tech/#merchandise'],['Kitting','#kitting'],['Employee Platform','#employee'],['How it works','#steps'],['Our six services','#features']]],
['Storage & delivery',[['Global DDP delivery & event staff','/swag-fulfillment/'],['Global warehouse','#warehouse'],['Warehousing & Fulfillment','/services/warehousing.html'],['Shipping',track],['Track a shipment',track],['On-site distribution','#distribution']]],
['Swag Platform',[['Manage orders & inventory','#client'],['Product proposals',proposals],['Portal login',portal],['Admin','/admin/'],['FAQ','#faq']]]],
social:[
['Social media',[['Channel management','#channels'],['WeChat, Xiaohongshu, Douyin, LinkedIn, X, Instagram, Facebook & YouTube','#global']]],
['Creative services',[['Brand photography','#photography'],['Video production','#video']]],
['Featured work',[['Campaign gallery','#social'],['Watch the social cut','play1']]]],
events:[
['Plan & deliver',[['Campus recruiting events','/quant-finance/campus-recruiting/'],['Trading competitions & hackathons','/events/hackathons/'],['Event planning','#planning'],['On-site distribution','#distribution'],['Event essentials','#essentials']]],
['Spaces & exhibits',[['Conference booth design & operations','/events/conference-booths/'],[solutions[2][0],solutions[2][2]],[solutions[1][0],solutions[1][2]],['Kitting','#kitting']]],
['Featured work',[['Mini keyboard workshop','#keyboard-workshop'],['Squishy Lab','#squishy-lab'],['Vintage Swag Day','#swag-day'],['Event gallery','#events'],['Watch the event reel','play2']]]]
}
