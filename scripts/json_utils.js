const fs = require('fs');

const { stringifyJsonContent: stringifyJsonAscii } = require('../geoguessr-meta.user.js');

function readJson(filePath, fallback) {
    if (fallback !== undefined && !fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeJsonAscii(filePath, data) {
    fs.writeFileSync(filePath, stringifyJsonAscii(data));
}

module.exports = {
    stringifyJsonAscii,
    readJson,
    writeJsonAscii,
};
