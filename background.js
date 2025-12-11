const SWIGGY_ORDERS_URL = "https://www.swiggy.com/dapi/order/all";
const DATA_CACHE_DURATION = 60 * 60 * 1000; 

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "swiggy-wrapped-connection") return;
  port.onMessage.addListener(async (msg) => {
    if (msg.action === "START_WRAPPED") {
      await runWrappedProcess(msg.apiKey, msg.months, port);
    }
  });
});

async function runWrappedProcess(apiKey, months, port) {
  const post = (type, data) => { try { port.postMessage({ type, ...data }); } catch (e) {} };
  const dataCacheKey = `swiggy_orders_data_${months}`;

  try {
    // --- STEP 1: FETCH DATA ---
    let allOrders = [];
    const storage = await chrome.storage.local.get([dataCacheKey]);
    const cachedRecord = storage[dataCacheKey];

    if (cachedRecord && (Date.now() - cachedRecord.timestamp < DATA_CACHE_DURATION)) {
      console.log(`⚡ CACHE HIT: Using ${cachedRecord.data.length} orders.`);
      post('STATUS_UPDATE', { text: "LOADED FROM CACHE..." });
      allOrders = cachedRecord.data;
    } else {
      post('STATUS_UPDATE', { text: "CONNECTING TO SWIGGY..." });
      const cutoffDate = new Date();
      cutoffDate.setMonth(cutoffDate.getMonth() - months);
      
      const rawOrders = await fetchOrdersUntilDate(cutoffDate, post);
      if (rawOrders.length === 0) throw new Error("No orders found.");

      allOrders = rawOrders.map(o => ({
        r: o.restaurant_name,
        p: o.order_total,
        h: new Date(o.order_time).getHours(),
        d: new Date(o.order_time).getDay(),
        i: o.order_items ? o.order_items.map(x => x.name) : []
      }));

      await chrome.storage.local.set({ [dataCacheKey]: { timestamp: Date.now(), data: allOrders } });
    }

    // --- STEP 2: RICH JS AGGREGATION ---
    post('STATUS_UPDATE', { text: "CRUNCHING NUMBERS..." });
    post('PROGRESS', { percent: 30 });

    let stats = {
      total_spent: 0, order_count: 0, 
      restaurant_freq: {}, item_freq: {}, 
      day_freq: { 0:0, 1:0, 2:0, 3:0, 4:0, 5:0, 6:0 }, 
      time_slots: { "Early Morning":0, "Breakfast":0, "Lunch":0, "Afternoon":0, "Dinner":0, "Late Night":0 },
      restaurant_items: {}, 
      // AI Enriched
      junk_count: 0, healthy_count: 0, total_calories_est: 0, wall_of_shame: [], category_freq: {},
      shame_pattern: { peak_day: "", peak_time: "" } // New field
    };

    allOrders.forEach(o => {
      stats.total_spent += o.p;
      stats.order_count++;
      stats.restaurant_freq[o.r] = (stats.restaurant_freq[o.r] || 0) + 1;
      stats.day_freq[o.d]++;
      
      // Time Logic
      const h = o.h;
      if (h >= 4 && h < 8) stats.time_slots["Early Morning"]++;
      else if (h >= 8 && h < 12) stats.time_slots["Breakfast"]++;
      else if (h >= 12 && h < 16) stats.time_slots["Lunch"]++;
      else if (h >= 16 && h < 19) stats.time_slots["Afternoon"]++;
      else if (h >= 19 && h < 23) stats.time_slots["Dinner"]++;
      else stats.time_slots["Late Night"]++;

      o.i.forEach(item => {
        stats.item_freq[item] = (stats.item_freq[item] || 0) + 1;
        if (!stats.restaurant_items[o.r]) stats.restaurant_items[o.r] = {};
        stats.restaurant_items[o.r][item] = (stats.restaurant_items[o.r][item] || 0) + 1;
      });
    });

    // --- STEP 3: ONE-SHOT AI ANALYSIS ---
    post('STATUS_UPDATE', { text: "ANALYZING NUTRITION..." });
    post('PROGRESS', { percent: 60 });

    const topItemsMap = getTopK(stats.item_freq, 100); 
    const uniqueItemNames = Object.keys(topItemsMap);
    
    const categorization = await callGeminiCategorizer(apiKey, uniqueItemNames);
    
    // Identify Junk Items
    let junkItemSet = new Set();

    uniqueItemNames.forEach(item => {
      const count = stats.item_freq[item];
      const category = categorization[item] || {}; 
      
      if (category.type === "Junk") {
        stats.junk_count += count;
        stats.wall_of_shame.push({ name: item, count: count });
        junkItemSet.add(item); // Track for pattern matching
      } else if (category.type === "Healthy") {
        stats.healthy_count += count;
      }
      
      if (category.cal) stats.total_calories_est += (category.cal * count);
      if (category.cuisine) stats.category_freq[category.cuisine] = (stats.category_freq[category.cuisine] || 0) + count;
    });

    // --- NEW: CALCULATE SHAME PATTERNS ---
    // Re-scan orders to find WHEN junk was ordered
    if (junkItemSet.size > 0) {
        let shameDays = { 0:0, 1:0, 2:0, 3:0, 4:0, 5:0, 6:0 };
        let shameTimes = { "Early Morning":0, "Breakfast":0, "Lunch":0, "Afternoon":0, "Dinner":0, "Late Night":0 };
        
        allOrders.forEach(o => {
            // If this order contains ANY junk item
            if (o.i.some(item => junkItemSet.has(item))) {
                shameDays[o.d]++;
                const h = o.h;
                if (h >= 4 && h < 8) shameTimes["Early Morning"]++;
                else if (h >= 8 && h < 12) shameTimes["Breakfast"]++;
                else if (h >= 12 && h < 16) shameTimes["Lunch"]++;
                else if (h >= 16 && h < 19) shameTimes["Afternoon"]++;
                else if (h >= 19 && h < 23) shameTimes["Dinner"]++;
                else shameTimes["Late Night"]++;
            }
        });

        // Find peaks
        const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
        stats.shame_pattern.peak_day = days[Object.keys(shameDays).reduce((a, b) => shameDays[a] > shameDays[b] ? a : b)];
        stats.shame_pattern.peak_time = Object.keys(shameTimes).reduce((a, b) => shameTimes[a] > shameTimes[b] ? a : b);
    }

    // --- STEP 4: FINAL REPORT GENERATION ---
    post('STATUS_UPDATE', { text: "WRITING THE SCRIPT..." });
    post('PROGRESS', { percent: 90 });
    
    const markdown = await callGeminiFinalize(apiKey, stats);
    post('RESULT', { data: markdown });

  } catch (err) { 
    console.error(err);
    post('ERROR', { text: err.message || "Unknown Error" }); 
  }
}

// --- FETCHING ---
async function fetchOrdersUntilDate(cutoffDate, post) {
  let allOrders = []; let nextOrderId = null; let keepFetching = true; let pageCount = 0;
  while (keepFetching && pageCount < 50) {
    let url = SWIGGY_ORDERS_URL + (nextOrderId ? `?order_id=${nextOrderId}` : "");
    const res = await fetch(url);
    const json = await res.json();
    const batch = json.data?.orders || [];
    
    if (batch.length === 0) break;

    const validOrders = batch.filter(o => new Date(o.order_time) >= cutoffDate);
    allOrders.push(...validOrders);
    
    post('STATUS_UPDATE', { text: `FETCHED ${allOrders.length} ORDERS...` });
    
    if (validOrders.length < batch.length) keepFetching = false;
    else nextOrderId = batch[batch.length - 1].order_id;
    pageCount++;
    await new Promise(r => setTimeout(r, 400));
  }
  return allOrders;
}

// --- AI 1: CATEGORIZER ---
async function callGeminiCategorizer(apiKey, items) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`;
  const prompt = `
  Analyze this food list: ${JSON.stringify(items)}
  Return a JSON Object mapping EACH item name to:
  1. "type": "Junk" (Pizza, Burger, Sweet, Fried, Oily, Soda, Biryani, Chaat) OR "Healthy" (Salad, Fruit, Soup, Home-style, Oats) OR "Neutral".
  2. "cuisine": "Biryani", "Pizza", "Burger", "South Indian", "Chinese", "Dessert", "Coffee", "North Indian", etc.
  3. "cal": Approximate calories per serving (Integer).
  OUTPUT JSON ONLY.
  `;
  
  const res = await fetch(url, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: "application/json", temperature: 0 } }) });
  const data = await res.json();
  return JSON.parse(data.candidates[0].content.parts[0].text);
}

// --- AI 2: FINAL WRITER ---
async function callGeminiFinalize(apiKey, stats) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`;

  const topRestaurants = getTopK(stats.restaurant_freq, 5);
  const richRestaurants = Object.keys(topRestaurants).map(rName => {
      const dishes = stats.restaurant_items[rName] || {};
      const topDish = Object.entries(dishes).sort((a,b) => b[1]-a[1])[0];
      return { 
          name: rName, 
          count: topRestaurants[rName], 
          favorite_dish: topDish ? `${topDish[0]} (${topDish[1]})` : "Everything" 
      };
  });

  const cleanStats = {
      total_spent: stats.total_spent,
      order_count: stats.order_count,
      top_restaurants_detailed: richRestaurants,
      top_items: getTopK(stats.item_freq, 5),
      category_freq: getTopK(stats.category_freq, 5),
      time_slots: stats.time_slots,
      day_freq: stats.day_freq,
      nutrition: { 
          junk: stats.junk_count, 
          healthy: stats.healthy_count, 
          avg_calories: Math.round(stats.total_calories_est / stats.order_count) || 0 
      },
      // Pass the specific timing of shame to AI
      shame_intel: {
          items: [...new Set(stats.wall_of_shame)].sort((a,b) => b.count - a.count).slice(0, 10),
          peak_day: stats.shame_pattern.peak_day,
          peak_time: stats.shame_pattern.peak_time
      }
  };

  const prompt = `
  Data: ${JSON.stringify(cleanStats)}
  
  Generate "Swiggy Wrapped 2025" Report.
  Tone: Witty, Gen-Z, Friendly, Gender-Neutral.
  
  **REQUIRED SECTIONS** (Exact Markdown Headers):
  
  # 🚨 THE OPENER
  (Intro for 2025. **CRITICAL: Keep it extremely short. Max 2 sentences. No scrolling.**)
  
  # 🏆 TOP CRAVINGS
  (Use 'top_restaurants_detailed'. Format list: "1. **Name** (X orders) - Mostly ordered: [Favorite Dish]. Witty comment.")
  
  # 🍽️ DISH OBSESSIONS
  (List Top 5 Items with counts. Roast slightly.)
  
  # 💸 THE DAMAGE
  (Total Spent ₹INR. Compare to something tangible.)
  
  # 🤡 WALL OF SHAME
  (Use 'shame_intel'. List junk items. **CRITICAL: Roast the user about ordering these specific items on [peak_day] during [peak_time].** e.g. "Pizza on Friday Late Nights? Classic behavior.")
  
  # 🥗 NUTRITION REPORT
  (Avg calories. Grade A-F. Mention Protein vs Carbs based on food types.)
  
  # 🍕 TOP CATEGORIES
  (List top cuisines.)
  
  # 🔮 THE VIBE
  (One sentence personality. **CRITICAL: Base this on the 'category_freq' and 'nutrition'.** e.g. If spicy/junk is high -> "Chaos Eater". If salads -> "Wellness Warrior".)
  
  # 📅 WEEKLY RITUALS
  (Analyze 'time_slots' & 'day_freq'. Mention peak routine.)
  
  Use emojis.
  `;
  
  const res = await fetch(url, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }) });
  const data = await res.json();
  return data.candidates[0].content.parts[0].text;
}

function getTopK(obj, k) { 
  return Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, k).reduce((acc, [key, v]) => ({ ...acc, [key]: v }), {}); 
}