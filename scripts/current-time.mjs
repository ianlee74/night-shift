const time = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
console.log(JSON.stringify({ output: 'now', fields: { current_time: time } }));