function dayKey(d = new Date()) {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
}

chrome.storage.local.get(["totalsByDay"], (res) => {
    const totalsByDay = res.totalsByDay || {};
    const today = totalsByDay[dayKey()] || { co2e_g: 0, energy_kwh: 0, events: 0 };

    document.getElementById("todayCo2").textContent = `${today.co2e_g.toFixed(1)} g`;
    document.getElementById("todayKwh").textContent = `${today.energy_kwh.toFixed(4)} kWh`;
    document.getElementById("todayEvents").textContent = `${today.events}`;
});