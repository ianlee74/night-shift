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
  // Sample cards: show one team's, and those that hold every word searched for.
  var filter = document.querySelector("[data-filter]");
  if (filter) {
    var finder = document.querySelector(".finder");
    var find = document.getElementById("sample-find");
    var none = document.querySelector(".nomatch");
    var teamBtns = Array.prototype.slice.call(filter.querySelectorAll("button"));
    var chosen = "all";
    var show = function () {
      var words = find ? find.value.toLowerCase().split(/\s+/).filter(Boolean) : [];
      var any = false;
      document.querySelectorAll("[data-cards]").forEach(function (box) {
        var some = false;
        box.querySelectorAll(".scard").forEach(function (c) {
          var hay = c.getAttribute("data-find");
          var on = (chosen === "all" || c.getAttribute("data-team") === chosen) && words.every(function (w) { return hay.indexOf(w) >= 0; });
          c.hidden = !on;
          some = some || on;
        });
        if (box.tagName === "SECTION") box.hidden = !some;
        any = any || some;
      });
      if (none) none.hidden = any;
    };
    teamBtns.forEach(function (b) {
      b.addEventListener("click", function () {
        chosen = b.getAttribute("data-team");
        teamBtns.forEach(function (x) { x.setAttribute("aria-pressed", String(x === b)); });
        show();
      });
    });
    if (find) find.addEventListener("input", show);
    filter.hidden = false;
    if (finder) finder.hidden = false;
    show();
  }

  // A process drawing, full screen.
  document.querySelectorAll("[data-full]").forEach(function (b) {
    var fig = document.getElementById(b.getAttribute("data-full"));
    if (!fig || !fig.requestFullscreen) return;
    b.hidden = false;
    b.addEventListener("click", function () { fig.requestFullscreen().catch(function () {}); });
    fig.querySelector("[data-close]").addEventListener("click", function () { document.exitFullscreen(); });
  });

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
