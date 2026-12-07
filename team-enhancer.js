(function(){
  'use strict';

  // Older Safari (before 13.1) can't read optional chaining, so these helpers stand in for it.
  function txt(el) { return el && el.textContent ? el.textContent.trim() : ''; }
  function find(el, sel) { return el ? el.querySelector(sel) : null; }
  function hrefMatch(a, re) { return a && a.href ? a.href.match(re) : null; }
  
  const CACHE_DURATION = 24 * 60 * 60 * 1000; // 1 day (rosters change in-season)
  const CACHE_PREFIX = 'lhTeamRoster_v2_';       // new key: ignores old caches that saved empty rosters
  
  // Browser storage can be full or blocked (Safari especially); never let that stop the tables.
  function cacheRead(key) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const c = JSON.parse(raw);
      if (!c || !c.data || Date.now() - c.timestamp >= CACHE_DURATION) return null;
      if (Object.keys(c.data).length === 0) return null; // empty = failed lookup, not data
      return c.data;
    } catch (e) { return null; }
  }
  function cacheWrite(key, data) {
    if (!data || Object.keys(data).length === 0) return; // never remember a failed/empty lookup
    try {
      localStorage.setItem(key, JSON.stringify({ data: data, timestamp: Date.now() }));
    } catch (e) {
      console.warn('Team Enhancer: could not cache roster:', e.message);
    }
  }
  function statTables() {
    return Array.from(document.querySelectorAll('table')).filter(table => {
      const headers = Array.from(table.querySelectorAll('thead th')).map(h => h.textContent.trim());
      return headers.includes('#') && headers.includes('Name');
    });
  }
  
  let running = false;
  let failures = 0;
  async function enhanceTeamStats() {
    if (running || failures >= 2) return;
    const url = location.href;
    const teamMatch = url.match(/team_instance\/(\d+)/);
    const seasonMatch = url.match(/subseason=(\d+)/);
    
    if (!teamMatch || !seasonMatch) return;
    
    const tables = statTables().filter(t => !t.hasAttribute('data-team-enhanced'));
    if (tables.length === 0) return;
    
    running = true;
    try {
      const teamInstanceId = teamMatch[1];
      const season = seasonMatch[1];
      const cacheKey = CACHE_PREFIX + teamInstanceId + '_' + season;
      
      let playerData = cacheRead(cacheKey);
      if (playerData) {
        console.log('Team Enhancer: using cached roster for team', teamInstanceId);
      } else {
        console.log('Team Enhancer: fetching roster data');
        playerData = await fetchRosterData(season);
        cacheWrite(cacheKey, playerData);
      }
      
      if (!playerData || Object.keys(playerData).length === 0) {
        failures++;
        console.log('Team Enhancer: no roster data available (will not be cached; reload to retry)');
        return;
      }
      
      console.log('Team Enhancer: roster loaded,', Object.keys(playerData).length, 'players');
      
      tables.forEach(table => {
        enhanceTable(table, playerData);
        table.setAttribute('data-team-enhanced', 'true');
      });
    } catch (e) {
      console.error('Team Enhancer error:', e);
    } finally {
      running = false;
    }
  }
  
  async function fetchRosterData(season) {
    // Find the roster link on the page
    let rosterUrl;
    
    // Try to find direct roster link
    const rosterLink = document.querySelector('a[href*="/roster/show/"]');
    if (rosterLink && rosterLink.href.includes('subseason')) {
      rosterUrl = rosterLink.href;
    } else {
      // Try to find "Roster" text link
      const links = Array.from(document.querySelectorAll('a'));
      const rosterTextLink = links.find(a => 
        a.textContent.trim() === 'Roster' && a.href.includes('/roster/')
      );
      
      if (rosterTextLink && rosterTextLink.href.includes('subseason')) {
        rosterUrl = rosterTextLink.href;
      } else {
        // Try to construct from team page link
        const teamPageLink = document.querySelector('a[href*="/page/show/"]');
        if (teamPageLink) {
          const teamIdMatch = teamPageLink.href.match(/page\/show\/(\d+)/);
          if (teamIdMatch) {
            rosterUrl = `/roster/show/${teamIdMatch[1]}?subseason=${season}`;
          }
        }
      }
    }
    
    if (!rosterUrl) {
      console.log('Could not find roster URL');
      return {};
    }
    
    // Same-site relative address, so www / no-www never makes it a cross-site request
    try {
      const u = new URL(rosterUrl, location.href);
      rosterUrl = u.pathname + u.search;
    } catch (e) {}
    
    console.log('Fetching roster from:', rosterUrl);
    
    // AbortController (request time limit) only exists in Safari 12.1+; skip the limit on older browsers
    const controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 10000) : null;
    try {
      const opts = { credentials: 'same-origin' };
      if (controller) opts.signal = controller.signal;
      const response = await fetch(rosterUrl, opts);
      clearTimeout(timer);
      if (!response.ok) {
        console.log('Roster fetch failed:', response.status);
        return {};
      }
      
      const html = await response.text();
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const playerMap = {};
      
      // Parse roster table
      doc.querySelectorAll('table tbody tr').forEach(row => {
        const cells = row.querySelectorAll('td');
        if (cells.length >= 5) {
          const number = txt(cells[0]);
          const nameLink = find(cells[2], 'a');
          const playerName = txt(nameLink);
          const position = txt(cells[3]);
          const grade = txt(cells[4]);
          
          if (number && playerName && number !== 'MGR') {
            // Create a normalized key for matching
            const normalizedName = playerName.toLowerCase().replace(/[^a-z]/g, '');
            const key = `${number}_${normalizedName}`;
            
            playerMap[key] = {
              number: number,
              name: playerName,
              position: position || '',
              grade: grade || ''
            };
          }
        }
      });
      
      console.log('Parsed roster:', Object.keys(playerMap).length, 'players');
      return playerMap;
    } catch (error) {
      clearTimeout(timer);
      console.error('Error fetching roster:', error);
      return {};
    }
  }
  
  function enhanceTable(table, playerData) {
    const headerRow = table.querySelector('thead tr');
    const bodyRows = table.querySelectorAll('tbody tr');
    
    if (!headerRow || bodyRows.length === 0) return;
    
    // Check if already enhanced
    if (headerRow.textContent.includes('Pos') || headerRow.textContent.includes('Grade')) {
      console.log('Table already enhanced');
      return;
    }
    
    const headers = headerRow.querySelectorAll('th');
    let numberIndex = -1;
    let nameIndex = -1;
    
    headers.forEach((header, index) => {
      const text = header.textContent.trim();
      if (text === '#') numberIndex = index;
      if (text === 'Name') nameIndex = index;
    });
    
    if (numberIndex === -1 || nameIndex === -1) {
      console.log('Could not find # or Name columns');
      return;
    }
    
    const sampleHeader = headers[0];
    
    // Add Position header
    const posHeader = document.createElement('th');
    posHeader.textContent = 'Pos';
    posHeader.className = sampleHeader.className;
    posHeader.style.cssText = 'text-align: center; font-weight: bold;';
    posHeader.title = 'Sort by Position';
    
    // Add Grade header
    const gradeHeader = document.createElement('th');
    gradeHeader.textContent = 'Grade';
    gradeHeader.className = sampleHeader.className;
    gradeHeader.style.cssText = 'text-align: center; font-weight: bold;';
    gradeHeader.title = 'Sort by Grade';
    
    // Insert headers after Name column
    headers[nameIndex].after(gradeHeader);
    headers[nameIndex].after(posHeader);
    
    let matchedCount = 0;
    
    // Add data to rows
    bodyRows.forEach(row => {
      const cells = row.querySelectorAll('td');
      if (cells.length === 0) return;
      
      const number = txt(cells[numberIndex]);
      const nameCell = cells[nameIndex];
      const nameLink = find(nameCell, 'a');
      const playerName = txt(nameLink) || txt(nameCell);
      
      let position = '';
      let grade = '';
      
      if (number && playerName) {
        // Try to match player
        const normalizedName = playerName.toLowerCase().replace(/[^a-z]/g, '');
        const key = `${number}_${normalizedName}`;
        
        const playerInfo = playerData[key];
        if (playerInfo) {
          position = playerInfo.position;
          grade = playerInfo.grade;
          matchedCount++;
        } else {
          console.log('No match for:', number, playerName, 'key:', key);
        }
      }
      
      // Create Position cell
      const posCell = document.createElement('td');
      posCell.textContent = position;
      posCell.className = cells[0].className;
      posCell.style.cssText = 'text-align: center; font-weight: 600;';
      
      // Create Grade cell
      const gradeCell = document.createElement('td');
      gradeCell.textContent = grade;
      gradeCell.className = cells[0].className;
      gradeCell.style.textAlign = 'center';
      
      // Insert cells after Name column
      cells[nameIndex].after(gradeCell);
      cells[nameIndex].after(posCell);
    });
    
    console.log(`Enhanced table: ${matchedCount}/${bodyRows.length} players matched`);
    
    // Set up proper bidirectional sorting for all columns
    const allHeaders = headerRow.querySelectorAll('th');
    allHeaders.forEach((header, index) => {
      const headerText = header.textContent.trim();
      if (headerText) {
        // Clear any existing handlers
        header.onclick = null;
        header.style.cursor = 'pointer';
        
        // Add new sort handler
        header.onclick = () => sortTableBidirectional(table, index, headerText);
      }
    });
    
    console.log('Set up bidirectional sorting for all columns');

    // Auto-sort by PTS (most to least) on load — skater table
    const ptsIdx = Array.from(allHeaders).findIndex(h => h.textContent.trim() === 'PTS');
    if (ptsIdx >= 0) sortTableBidirectional(table, ptsIdx, 'PTS');

    // Auto-sort by MIN (most to least) on load — goalie table
    const minIdx = Array.from(allHeaders).findIndex(h => h.textContent.trim() === 'MIN');
    if (minIdx >= 0) sortTableBidirectional(table, minIdx, 'MIN');
  }
  
  function sortTableBidirectional(table, columnIndex, headerText) {
    const tbody = table.querySelector('tbody');
    const rows = Array.from(tbody.querySelectorAll('tr'));
    
    // Get current sort state for this column
    const currentDir = table.dataset[`sort${columnIndex}`] || 'none';
    let newDir;
    
    // Determine new direction
    if (currentDir === 'none' || currentDir === 'asc') {
      newDir = 'desc'; // Start with descending (most to least)
    } else {
      newDir = 'asc'; // Then ascending (least to most)
    }
    
    // Clear all column sort states
    Object.keys(table.dataset).forEach(key => {
      if (key.startsWith('sort')) {
        delete table.dataset[key];
      }
    });
    
    // Set new sort state
    table.dataset[`sort${columnIndex}`] = newDir;
    
    // Determine if this is a numeric column
    const isNumeric = rows.some(row => {
      const cell = row.querySelectorAll('td')[columnIndex];
      const text = txt(cell);
      return text && !isNaN(parseFloat(text.replace(/,/g, '')));
    });
    
    rows.sort((a, b) => {
      const aCell = a.querySelectorAll('td')[columnIndex];
      const bCell = b.querySelectorAll('td')[columnIndex];
      const aVal = txt(aCell);
      const bVal = txt(bCell);
      
      let comparison;
      
      if (isNumeric) {
        // Numeric comparison
        const aNum = parseFloat(aVal.replace(/,/g, '')) || 0;
        const bNum = parseFloat(bVal.replace(/,/g, '')) || 0;
        comparison = aNum - bNum;
      } else {
        // Text comparison
        comparison = aVal.localeCompare(bVal);
      }
      
      return newDir === 'desc' ? -comparison : comparison;
    });
    
    rows.forEach(row => tbody.appendChild(row));
    
    console.log(`Sorted column ${columnIndex} (${headerText}) ${newDir}`);
  }
  
  function sortTable(table, columnIndex) {
    const tbody = table.querySelector('tbody');
    const rows = Array.from(tbody.querySelectorAll('tr'));
    
    const currentDir = table.dataset[`sort${columnIndex}`];
    const direction = currentDir === 'asc' ? 'desc' : 'asc';
    table.dataset[`sort${columnIndex}`] = direction;
    
    rows.sort((a, b) => {
      const aVal = txt(a.querySelectorAll('td')[columnIndex]);
      const bVal = txt(b.querySelectorAll('td')[columnIndex]);
      
      if (direction === 'asc') {
        return aVal.localeCompare(bVal);
      } else {
        return bVal.localeCompare(aVal);
      }
    });
    
    rows.forEach(row => tbody.appendChild(row));
  }
  
  // Clear the old-format saved rosters (some were saved empty and blocked the tables for 7 days)
  try {
    const old = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && /^team_roster_\d+_\d+$/.test(k)) old.push(k);
    }
    old.forEach(k => localStorage.removeItem(k));
  } catch (e) {}
  
  // Initialize: try now, then keep checking for ~15s in case the tables arrive late
  // or SportsEngine swaps them in after load.
  function init() {
    enhanceTeamStats();
    let tries = 0;
    const iv = setInterval(() => {
      enhanceTeamStats();
      if (++tries >= 15) clearInterval(iv);
    }, 1000);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
  
})();
