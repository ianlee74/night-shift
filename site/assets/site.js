// Night Shift website: theme toggle, mobile menu, tabs and guide search. The pages work without it.
(function () {
  var root = document.documentElement;
  var themeBtn = document.querySelector(".theme-btn");
  function dark() {
    var t = root.dataset.theme;
    return t ? t === "dark" : !window.matchMedia("(prefers-color-scheme: light)").matches;
  }
  function paint() {
    if (themeBtn) themeBtn.setAttribute("aria-pressed", String(dark()));
  }
  if (themeBtn) {
    themeBtn.addEventListener("click", function () {
      var next = dark() ? "light" : "dark";
      root.dataset.theme = next;
      try { localStorage.setItem("ns-theme", next); } catch (e) {}
      paint();
    });
    paint();
  }

  var menuBtn = document.querySelector(".menu-btn");
  var menu = document.getElementById("menu");
  if (menuBtn && menu) {
    menuBtn.addEventListener("click", function () {
      var open = menu.classList.toggle("open");
      menuBtn.setAttribute("aria-expanded", String(open));
    });
  }

  // Tabs: real buttons with aria-selected and arrow keys. Without JS every panel shows.
  function tabs(list, select) {
    var btns = Array.prototype.slice.call(list.querySelectorAll('[role="tab"]'));
    list.hidden = false;
    function pick(i, focus) {
      btns.forEach(function (b, j) {
        b.setAttribute("aria-selected", String(i === j));
        b.tabIndex = i === j ? 0 : -1;
      });
      if (focus) btns[i].focus();
      select(i, btns[i]);
    }
    btns.forEach(function (b, i) {
      b.addEventListener("click", function () { pick(i, false); });
      b.addEventListener("keydown", function (e) {
        var n = btns.length;
        var to = e.key === "ArrowRight" ? (i + 1) % n : e.key === "ArrowLeft" ? (i + n - 1) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
        if (to >= 0) { e.preventDefault(); pick(to, true); }
      });
    });
    pick(0, false);
  }
  var ask = document.querySelector('[data-tabs="ask"]');
  if (ask) {
    var panels = document.querySelectorAll('[data-panel="ask"]');
    tabs(ask, function (i) { panels.forEach(function (p, j) { p.hidden = i !== j; }); });
  }
  var team = document.querySelector('[data-tabs="team"]');
  if (team) {
    var cards = document.querySelectorAll("#team-cards .scard");
    tabs(team, function (i, b) {
      var key = b.getAttribute("data-team");
      cards.forEach(function (c) { c.hidden = key !== "all" && c.getAttribute("data-team") !== key; });
    });
  }

  // Guide search over guide/search.json.
  var box = document.querySelector(".gsearch");
  if (box) {
    var input = box.querySelector("input");
    var out = box.querySelector("ul");
    var index = null;
    var load = function () {
      if (index) return Promise.resolve(index);
      return fetch(box.getAttribute("data-index")).then(function (r) { return r.json(); }).then(function (j) { return (index = j); });
    };
    input.addEventListener("input", function () {
      var words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
      out.textContent = "";
      if (!words.length) return;
      load().then(function (list) {
        list.filter(function (e) {
          var hay = (e.text + " " + e.excerpt).toLowerCase();
          return words.every(function (w) { return hay.indexOf(w) >= 0; });
        }).slice(0, 12).forEach(function (e) {
          var li = document.createElement("li");
          var a = document.createElement("a");
          a.href = e.page + ".html#" + e.id;
          a.textContent = e.text;
          li.appendChild(a);
          out.appendChild(li);
        });
        if (!out.children.length) out.textContent = "Nothing found.";
      }).catch(function () { out.textContent = "Search needs the site to be served over http. Use the chapter list instead."; });
    });
  }
})();
