/**
 * pinoutHoverProvider.ts — Embedded Microcontroller Pinout & Peripheral Hover Intelligence
 *
 * Provides rich hardware hover cards in Monaco Editor for MCU GPIOs, analog pins,
 * hardware bus mappings (I2C/SPI/UART/PWM), and strapping pin boot warnings.
 */

import * as monaco from 'monaco-editor';

export interface PinCapability {
    pin: string;
    aliases: string[];
    adc?: string;
    dac?: string;
    pwm?: string;
    touch?: string;
    spi?: string;
    i2c?: string;
    uart?: string;
    rtc?: string;
    warning?: string;
    note?: string;
}

export interface BoardPinoutData {
    boardFamily: string;
    pins: Record<string, PinCapability>;
}

export const HARDWARE_PINOUTS: Record<string, BoardPinoutData> = {
    // ESP32 Standard (WROOM / NodeMCU-32S)
    'esp32': {
        boardFamily: 'ESP32 (Dual Core Xtensa LX6)',
        pins: {
            '0': { pin: 'GPIO0', aliases: ['0', 'D0', 'BOOT'], touch: 'TOUCH1', adc: 'ADC2_CH1', pwm: 'PWM (All channels)', rtc: 'RTC_IO11', warning: '⚠️ Strapping Pin: Must be HIGH for normal SPI boot; LOW on reset enters ROM download/flash mode.' },
            '1': { pin: 'GPIO1', aliases: ['1', 'TX', 'TX0', 'U0TXD'], uart: 'UART0 TX (Debug Serial)', warning: 'Occupied by Serial monitor console. Avoid using as general GPIO if debugging.' },
            '2': { pin: 'GPIO2', aliases: ['2', 'D2', 'LED_BUILTIN'], touch: 'TOUCH2', adc: 'ADC2_CH2', pwm: 'PWM', rtc: 'RTC_IO12', note: 'Built-in blue LED on many NodeMCU/DevKit boards.', warning: '⚠️ Strapping Pin: Must be floating or LOW during flashing.' },
            '3': { pin: 'GPIO3', aliases: ['3', 'RX', 'RX0', 'U0RXD'], uart: 'UART0 RX (Debug Serial)', warning: 'Occupied by Serial monitor console.' },
            '4': { pin: 'GPIO4', aliases: ['4', 'D4'], touch: 'TOUCH0', adc: 'ADC2_CH0', pwm: 'PWM', rtc: 'RTC_IO10' },
            '5': { pin: 'GPIO5', aliases: ['5', 'D5', 'SS', 'CS'], spi: 'VSPI CS/SS', pwm: 'PWM', warning: '⚠️ Strapping Pin: Generates PWM timing signals during boot.' },
            '12': { pin: 'GPIO12', aliases: ['12', 'D12'], touch: 'TOUCH5', adc: 'ADC2_CH5', spi: 'HSPI MISO', rtc: 'RTC_IO15', warning: '⚠️ Strapping Pin: MTDI flash voltage selector. If pulled HIGH at boot, flash voltage sets to 1.8V instead of 3.3V, causing bootloop.' },
            '13': { pin: 'GPIO13', aliases: ['13', 'D13'], touch: 'TOUCH4', adc: 'ADC2_CH4', spi: 'HSPI MOSI', rtc: 'RTC_IO14', pwm: 'PWM' },
            '14': { pin: 'GPIO14', aliases: ['14', 'D14'], touch: 'TOUCH6', adc: 'ADC2_CH6', spi: 'HSPI SCK', rtc: 'RTC_IO16', pwm: 'PWM' },
            '15': { pin: 'GPIO15', aliases: ['15', 'D15'], touch: 'TOUCH3', adc: 'ADC2_CH3', spi: 'HSPI CS', rtc: 'RTC_IO13', warning: '⚠️ Strapping Pin: Outputs debug log at boot.' },
            '18': { pin: 'GPIO18', aliases: ['18', 'D18', 'SCK'], spi: 'VSPI SCK', pwm: 'PWM' },
            '19': { pin: 'GPIO19', aliases: ['19', 'D19', 'MISO'], spi: 'VSPI MISO', pwm: 'PWM' },
            '21': { pin: 'GPIO21', aliases: ['21', 'D21', 'SDA'], i2c: 'Wire I2C SDA (Default)', pwm: 'PWM' },
            '22': { pin: 'GPIO22', aliases: ['22', 'D22', 'SCL'], i2c: 'Wire I2C SCL (Default)', pwm: 'PWM' },
            '23': { pin: 'GPIO23', aliases: ['23', 'D23', 'MOSI'], spi: 'VSPI MOSI', pwm: 'PWM' },
            '25': { pin: 'GPIO25', aliases: ['25', 'D25', 'DAC1'], dac: 'DAC Channel 1 (8-bit True Analog Out)', adc: 'ADC2_CH8', pwm: 'PWM', rtc: 'RTC_IO6' },
            '26': { pin: 'GPIO26', aliases: ['26', 'D26', 'DAC2'], dac: 'DAC Channel 2 (8-bit True Analog Out)', adc: 'ADC2_CH9', pwm: 'PWM', rtc: 'RTC_IO7' },
            '27': { pin: 'GPIO27', aliases: ['27', 'D27'], touch: 'TOUCH7', adc: 'ADC2_CH7', pwm: 'PWM', rtc: 'RTC_IO17' },
            '32': { pin: 'GPIO32', aliases: ['32', 'D32'], touch: 'TOUCH9', adc: 'ADC1_CH4 (Safe during Wi-Fi)', pwm: 'PWM', rtc: 'RTC_IO9' },
            '33': { pin: 'GPIO33', aliases: ['33', 'D33'], touch: 'TOUCH8', adc: 'ADC1_CH5 (Safe during Wi-Fi)', pwm: 'PWM', rtc: 'RTC_IO8' },
            '34': { pin: 'GPIO34', aliases: ['34', 'D34'], adc: 'ADC1_CH6 (Safe during Wi-Fi)', rtc: 'RTC_IO4', warning: 'Input Only! No internal pull-up or pull-down resistor.' },
            '35': { pin: 'GPIO35', aliases: ['35', 'D35'], adc: 'ADC1_CH7 (Safe during Wi-Fi)', rtc: 'RTC_IO5', warning: 'Input Only! No internal pull-up or pull-down resistor.' },
            '36': { pin: 'GPIO36', aliases: ['36', 'VP', 'A0'], adc: 'ADC1_CH0 (Safe during Wi-Fi)', rtc: 'RTC_IO0', warning: 'Input Only (Sensor VP)! No output capability.' },
            '39': { pin: 'GPIO39', aliases: ['39', 'VN', 'A3'], adc: 'ADC1_CH3 (Safe during Wi-Fi)', rtc: 'RTC_IO3', warning: 'Input Only (Sensor VN)! No output capability.' },
        }
    },
    // Raspberry Pi RP2040 (Raspberry Pi Pico)
    'rp2040': {
        boardFamily: 'RP2040 (Dual Core ARM Cortex-M0+)',
        pins: {
            '0': { pin: 'GP0', aliases: ['0', 'GP0'], uart: 'UART0 TX', i2c: 'I2C0 SDA', spi: 'SPI0 RX', pwm: 'PWM0 A' },
            '1': { pin: 'GP1', aliases: ['1', 'GP1'], uart: 'UART0 RX', i2c: 'I2C0 SCL', spi: 'SPI0 CS', pwm: 'PWM0 B' },
            '4': { pin: 'GP4', aliases: ['4', 'GP4', 'SDA'], i2c: 'I2C0 SDA (Default)', uart: 'UART1 TX', spi: 'SPI0 RX', pwm: 'PWM2 A' },
            '5': { pin: 'GP5', aliases: ['5', 'GP5', 'SCL'], i2c: 'I2C0 SCL (Default)', uart: 'UART1 RX', spi: 'SPI0 CS', pwm: 'PWM2 B' },
            '16': { pin: 'GP16', aliases: ['16', 'GP16', 'MISO'], spi: 'SPI0 RX/MISO', i2c: 'I2C0 SDA', uart: 'UART0 TX', pwm: 'PWM0 A' },
            '17': { pin: 'GP17', aliases: ['17', 'GP17', 'CS'], spi: 'SPI0 CS', i2c: 'I2C0 SCL', uart: 'UART0 RX', pwm: 'PWM0 B' },
            '18': { pin: 'GP18', aliases: ['18', 'GP18', 'SCK'], spi: 'SPI0 SCK', i2c: 'I2C1 SDA', pwm: 'PWM1 A' },
            '19': { pin: 'GP19', aliases: ['19', 'GP19', 'MOSI'], spi: 'SPI0 TX/MOSI', i2c: 'I2C1 SCL', pwm: 'PWM1 B' },
            '25': { pin: 'GP25', aliases: ['25', 'GP25', 'LED_BUILTIN'], pwm: 'PWM4 B', note: 'Built-in Green LED on standard Pico.' },
            '26': { pin: 'GP26', aliases: ['26', 'GP26', 'A0'], adc: 'ADC0 (12-bit)', i2c: 'I2C1 SDA', uart: 'UART1 TX', pwm: 'PWM5 A' },
            '27': { pin: 'GP27', aliases: ['27', 'GP27', 'A1'], adc: 'ADC1 (12-bit)', i2c: 'I2C1 SCL', uart: 'UART1 RX', pwm: 'PWM5 B' },
            '28': { pin: 'GP28', aliases: ['28', 'GP28', 'A2'], adc: 'ADC2 (12-bit)', pwm: 'PWM6 A' },
        }
    },
    // Arduino Uno / Nano (ATmega328P)
    'avr': {
        boardFamily: 'ATmega328P (8-bit AVR)',
        pins: {
            '0': { pin: 'D0', aliases: ['0', 'RX'], uart: 'USART RX', warning: 'Serial communication pin.' },
            '1': { pin: 'D1', aliases: ['1', 'TX'], uart: 'USART TX', warning: 'Serial communication pin.' },
            '2': { pin: 'D2', aliases: ['2'], note: 'External Interrupt INT0' },
            '3': { pin: 'D3', aliases: ['3'], pwm: 'Timer2 PWM (OC2B)', note: 'External Interrupt INT1' },
            '5': { pin: 'D5', aliases: ['5'], pwm: 'Timer0 PWM (OC0B)' },
            '6': { pin: 'D6', aliases: ['6'], pwm: 'Timer0 PWM (OC0A)' },
            '9': { pin: 'D9', aliases: ['9'], pwm: 'Timer1 PWM (OC1A)' },
            '10': { pin: 'D10', aliases: ['10', 'SS'], pwm: 'Timer1 PWM (OC1B)', spi: 'SPI SS' },
            '11': { pin: 'D11', aliases: ['11', 'MOSI'], pwm: 'Timer2 PWM (OC2A)', spi: 'SPI MOSI' },
            '12': { pin: 'D12', aliases: ['12', 'MISO'], spi: 'SPI MISO' },
            '13': { pin: 'D13', aliases: ['13', 'SCK', 'LED_BUILTIN'], spi: 'SPI SCK', note: 'Built-in LED' },
            'A0': { pin: 'A0', aliases: ['A0', '14'], adc: 'ADC Channel 0 (10-bit)' },
            'A1': { pin: 'A1', aliases: ['A1', '15'], adc: 'ADC Channel 1 (10-bit)' },
            'A2': { pin: 'A2', aliases: ['A2', '16'], adc: 'ADC Channel 2 (10-bit)' },
            'A3': { pin: 'A3', aliases: ['A3', '17'], adc: 'ADC Channel 3 (10-bit)' },
            'A4': { pin: 'A4', aliases: ['A4', '18', 'SDA'], adc: 'ADC Channel 4 (10-bit)', i2c: 'TWI / I2C SDA' },
            'A5': { pin: 'A5', aliases: ['A5', '19', 'SCL'], adc: 'ADC Channel 5 (10-bit)', i2c: 'TWI / I2C SCL' },
        }
    }
};

/**
 * Register Monaco Hover Provider for Microcontroller Pinouts and GPIO intelligence.
 */
export function registerPinoutHoverProvider(activeBoardFQBN: string = ''): monaco.IDisposable {
    const fqbnLower = (activeBoardFQBN || '').toLowerCase();
    const boardKey = fqbnLower.includes('rp2040') || fqbnLower.includes('pico') 
        ? 'rp2040' 
        : fqbnLower.includes('avr') || fqbnLower.includes('uno') || fqbnLower.includes('nano')
        ? 'avr' 
        : 'esp32'; // Default to ESP32 pinout database

    const boardData = HARDWARE_PINOUTS[boardKey] || HARDWARE_PINOUTS['esp32'];

    return monaco.languages.registerHoverProvider(['cpp', 'c', 'arduino'], {
        provideHover(model, position) {
            const word = model.getWordAtPosition(position);
            if (!word) return null;

            const token = word.word;
            
            // Check if token matches a pin identifier or alias
            let matchedPin: PinCapability | null = null;

            for (const pinKey of Object.keys(boardData.pins)) {
                const info = boardData.pins[pinKey];
                if (
                    pinKey.toLowerCase() === token.toLowerCase() ||
                    info.pin.toLowerCase() === token.toLowerCase() ||
                    info.aliases.some(a => a.toLowerCase() === token.toLowerCase())
                ) {
                    matchedPin = info;
                    break;
                }
            }

            if (!matchedPin) return null;

            const lineContent = model.getLineContent(position.lineNumber);
            const isPinFunction = lineContent.includes('pinMode') || 
                                 lineContent.includes('digitalWrite') || 
                                 lineContent.includes('digitalRead') || 
                                 lineContent.includes('analogRead') || 
                                 lineContent.includes('analogWrite') || 
                                 lineContent.includes('attachInterrupt') ||
                                 lineContent.includes('#define') ||
                                 lineContent.includes('const int');

            // If it's a bare small number like '0' or '2' and NOT in a pin-related line, skip to avoid spam
            if (!isPinFunction && /^\d+$/.test(token)) {
                return null;
            }

            const markdownLines: string[] = [
                `### ⚡ ${matchedPin.pin} Hardware Specs`,
                `*Target: **${boardData.boardFamily}***\n`
            ];

            if (matchedPin.aliases.length > 0) {
                markdownLines.push(`**Aliases:** \`${matchedPin.aliases.join('`, `')}\``);
            }
            if (matchedPin.adc) {
                markdownLines.push(`- **ADC (Analog In):** ${matchedPin.adc}`);
            }
            if (matchedPin.dac) {
                markdownLines.push(`- **DAC (True Analog Out):** ${matchedPin.dac}`);
            }
            if (matchedPin.pwm) {
                markdownLines.push(`- **Hardware PWM:** ${matchedPin.pwm}`);
            }
            if (matchedPin.i2c) {
                markdownLines.push(`- **I2C Bus:** ${matchedPin.i2c}`);
            }
            if (matchedPin.spi) {
                markdownLines.push(`- **SPI Bus:** ${matchedPin.spi}`);
            }
            if (matchedPin.uart) {
                markdownLines.push(`- **UART Serial:** ${matchedPin.uart}`);
            }
            if (matchedPin.touch) {
                markdownLines.push(`- **Capacitive Touch:** ${matchedPin.touch}`);
            }
            if (matchedPin.rtc) {
                markdownLines.push(`- **Deep-Sleep RTC Domain:** ${matchedPin.rtc}`);
            }
            if (matchedPin.note) {
                markdownLines.push(`\nℹ️ **Note:** ${matchedPin.note}`);
            }
            if (matchedPin.warning) {
                markdownLines.push(`\n${matchedPin.warning}`);
            }

            return {
                range: new monaco.Range(
                    position.lineNumber,
                    word.startColumn,
                    position.lineNumber,
                    word.endColumn
                ),
                contents: [
                    { value: markdownLines.join('\n') }
                ]
            };
        }
    });
}
